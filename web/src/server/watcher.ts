import { formatUnits, getAbiItem, parseEventLogs, type Hex, type Log } from "viem";
import { streamoDonationsAbi } from "@/lib/abi";
import { donationsAddress, startBlock, tokenFor } from "@/lib/config";
import type { DonationAlert } from "@/lib/types";
import { publicClient } from "./chain";
import { store } from "./store";
import { bus } from "./bus";

/**
 * Projects the contract's event log into the alert stream and the dashboard.
 *
 * Two events are indexed in a single `eth_getLogs` pass:
 *
 *   Donation           -> overlay alert + history + running totals
 *   StreamerRegistered -> the streamer directory on the home page
 *
 * Two paths feed the same de-duplicated sink:
 *
 *  1. `poll()` — the source of truth. Scans every block from the contract's
 *     deployment forward, so history is rebuilt from chain rather than only
 *     covering whatever happened while the server was up.
 *  2. `ingestTransaction()` — the fast path. The donor's browser posts its tx
 *     hash the moment it confirms; we re-read the receipt from the chain before
 *     believing any of it, so this is a latency optimisation, not a trust hole.
 *
 * `store.claim()` guarantees exactly-once delivery no matter which wins.
 */

const donationEvent = getAbiItem({ abi: streamoDonationsAbi, name: "Donation" });
const registeredEvent = getAbiItem({ abi: streamoDonationsAbi, name: "StreamerRegistered" });

/**
 * The public Monad RPC rejects `eth_getLogs` spans wider than 100 blocks with
 * `-32614: eth_getLogs is limited to a 100 range`. Every scan must be chunked.
 */
const CHUNK_BLOCKS = BigInt(process.env.WATCHER_CHUNK_BLOCKS ?? "100");

/** Re-scan this many already-seen blocks each tick to absorb shallow reorgs. */
const RESCAN_OVERLAP = BigInt(process.env.WATCHER_RESCAN_OVERLAP ?? "5");

/**
 * Chunks per tick. Generous so a cold start catches up quickly, but bounded so
 * a months-old contract can't fire thousands of requests in one go.
 */
const MAX_CHUNKS_PER_TICK = Number(process.env.WATCHER_MAX_CHUNKS_PER_TICK ?? "40");

const POLL_INTERVAL_MS = Number(process.env.WATCHER_POLL_MS ?? "1000");

/**
 * Fallback when NEXT_PUBLIC_START_BLOCK is unset: how far back a cold start
 * looks. Only used when we don't know the deployment block.
 */
const FALLBACK_LOOKBACK = BigInt(process.env.WATCHER_BACKFILL_BLOCKS ?? "0");

type WatcherState = {
  running: boolean;
  timer: NodeJS.Timeout | null;
  lastError: string | null;
  lastTickAt: number | null;
  consecutiveErrors: number;
  processed: number;
  /** True while the initial replay from the deployment block is still running. */
  syncing: boolean;
  headBlock: string | null;
};

const globalRef = globalThis as unknown as { __streamoWatcher?: WatcherState };
const state: WatcherState = (globalRef.__streamoWatcher ??= {
  running: false,
  timer: null,
  lastError: null,
  lastTickAt: null,
  consecutiveErrors: 0,
  processed: 0,
  syncing: false,
  headBlock: null,
});

type DonationLog = Log<bigint, number, false, typeof donationEvent>;
type RegisteredLog = Log<bigint, number, false, typeof registeredEvent>;

function toAlert(log: DonationLog, source: DonationAlert["source"]): DonationAlert | null {
  const args = log.args;
  if (
    args.streamer === undefined ||
    args.amount === undefined ||
    args.token === undefined ||
    args.id === undefined
  ) {
    return null;
  }

  const token = tokenFor(args.token);
  const rawName = (args.name ?? "").trim();

  return {
    key: `${log.transactionHash}:${log.logIndex}`,
    id: args.id.toString(),
    streamer: args.streamer.toLowerCase(),
    handle: (args.handle ?? "").toLowerCase(),
    donor: (args.donor ?? "0x").toLowerCase(),
    token: token.address,
    symbol: token.symbol,
    decimals: token.decimals,
    amount: args.amount.toString(),
    amountFormatted: trimAmount(formatUnits(args.amount, token.decimals)),
    name: rawName.length > 0 ? rawName : "Anonymous",
    message: args.message ?? "",
    timestamp: Number(args.timestamp ?? 0n),
    txHash: log.transactionHash ?? "0x",
    blockNumber: (log.blockNumber ?? 0n).toString(),
    source,
  };
}

/** "1.500000000000000000" -> "1.5", "0.010000" -> "0.01" */
function trimAmount(value: string): string {
  if (!value.includes(".")) return value;
  return value.replace(/\.?0+$/, "");
}

/**
 * De-duplicate, persist, and fan out. Safe to call from both ingest paths.
 *
 * `announce` is false while replaying history on a cold start: those donations
 * already happened, and firing them at the overlay would spam the stream with
 * days-old alerts on every restart.
 */
function deliver(alert: DonationAlert, announce: boolean): boolean {
  if (!store.claim(alert.key)) return false;
  store.record(alert);
  if (announce) bus.publish(alert);
  state.processed += 1;

  if (announce) {
    console.log(
      `[streamo/watcher] ${alert.source} donation #${alert.id} ` +
        `${alert.amountFormatted} ${alert.symbol} -> ${alert.handle || alert.streamer} ` +
        `from ${alert.name}`,
    );
  }
  return true;
}

function handleRegistration(log: RegisteredLog) {
  const handle = log.args.handle;
  const streamer = log.args.streamer;
  if (!handle || !streamer) return;
  if (!store.claim(`reg:${log.transactionHash}:${log.logIndex}`)) return;

  // Registration events carry no timestamp, and fetching the block for each one
  // would double the RPC traffic during a replay. Block number is monotonic and
  // good enough for ordering the directory; wall-clock precision isn't needed.
  store.registerStreamer(handle, streamer, Math.floor(Date.now() / 1000));
  console.log(`[streamo/watcher] streamer registered: @${handle} -> ${streamer}`);
}

async function scanRange(fromBlock: bigint, toBlock: bigint, announce: boolean) {
  if (!donationsAddress) return;

  // Both events in one request — halves the RPC round-trips during replay.
  const logs = await publicClient.getLogs({
    address: donationsAddress,
    events: [donationEvent, registeredEvent],
    fromBlock,
    toBlock,
  });

  for (const log of logs) {
    const named = log as unknown as { eventName?: string };
    if (named.eventName === "StreamerRegistered") {
      handleRegistration(log as unknown as RegisteredLog);
      continue;
    }
    if (named.eventName === "Donation") {
      const alert = toAlert(log as unknown as DonationLog, "chain");
      if (alert) deliver(alert, announce);
    }
  }
}

async function tick() {
  if (!donationsAddress) return;

  const latest = await publicClient.getBlockNumber();
  state.headBlock = latest.toString();

  let cursor = store.cursor;
  if (cursor === null) {
    // Prefer the deployment block: it makes the first run rebuild the full
    // history instead of starting blind at the current head.
    if (startBlock !== null) {
      cursor = startBlock > 0n ? startBlock - 1n : 0n;
      console.log(`[streamo/watcher] cold start, replaying from deploy block ${startBlock}`);
    } else {
      cursor = latest > FALLBACK_LOOKBACK ? latest - FALLBACK_LOOKBACK : 0n;
      console.warn(
        "[streamo/watcher] NEXT_PUBLIC_START_BLOCK not set — history before this " +
          `boot will be missing. Starting at block ${cursor}.`,
      );
    }
    store.setCursor(cursor);
  }

  if (latest <= cursor) {
    state.syncing = false;
    return;
  }

  // Step back a few blocks so a shallow reorg can't strand a log we skipped.
  // Re-reading already-claimed keys is free — `deliver` drops them.
  const overlapStart = cursor + 1n - RESCAN_OVERLAP;
  let from = overlapStart > 0n ? overlapStart : 0n;

  // More than one chunk behind means this is a replay, not live tailing. Old
  // donations get recorded but must not be announced to the overlay.
  const behind = latest - cursor;
  const replaying = behind > CHUNK_BLOCKS;
  state.syncing = replaying;

  let chunks = 0;
  let highest = cursor;

  while (from <= latest && chunks < MAX_CHUNKS_PER_TICK) {
    const to = from + CHUNK_BLOCKS - 1n < latest ? from + CHUNK_BLOCKS - 1n : latest;
    await scanRange(from, to, !replaying);

    if (to > highest) {
      highest = to;
      // Advance after every chunk rather than once at the end of the tick: a
      // long replay is then resumable instead of redoing thousands of blocks
      // after a crash, and /api/status shows real progress while it runs.
      store.setCursor(highest);
    }

    from = to + 1n;
    chunks += 1;
  }

  if (highest >= latest) state.syncing = false;
}

async function loop() {
  if (!state.running) return;
  try {
    await tick();
    state.lastError = null;
    state.consecutiveErrors = 0;
  } catch (err) {
    state.consecutiveErrors += 1;
    state.lastError = err instanceof Error ? err.message : String(err);
    // Noisy on the first few failures, then quiet — a dead RPC shouldn't spam.
    if (state.consecutiveErrors <= 3 || state.consecutiveErrors % 30 === 0) {
      console.error(
        `[streamo/watcher] poll failed (${state.consecutiveErrors}x):`,
        state.lastError,
      );
    }
  } finally {
    state.lastTickAt = Date.now();
    if (state.running) {
      const delay =
        state.consecutiveErrors === 0
          ? // Drain a backlog as fast as the RPC allows; idle politely once caught up.
            state.syncing
            ? 50
            : POLL_INTERVAL_MS
          : Math.min(POLL_INTERVAL_MS * 2 ** Math.min(state.consecutiveErrors, 4), 15_000);
      state.timer = setTimeout(loop, delay);
      state.timer.unref?.();
    }
  }
}

export function startWatcher() {
  if (state.running) return;
  if (!donationsAddress) {
    console.warn(
      "[streamo/watcher] NEXT_PUBLIC_DONATIONS_ADDRESS is not set — " +
        "on-chain donations will NOT produce alerts. Deploy the contract, set the " +
        "env var, and restart. (The /api/alerts/test preview still works.)",
    );
    return;
  }
  state.running = true;
  console.log(
    `[streamo/watcher] watching ${donationsAddress} every ${POLL_INTERVAL_MS}ms ` +
      `(${CHUNK_BLOCKS}-block chunks)`,
  );
  void loop();
}

export function stopWatcher() {
  state.running = false;
  if (state.timer) clearTimeout(state.timer);
  state.timer = null;
}

/**
 * Fast path: verify a donor-supplied tx hash against the chain and, if it really
 * contains a `Donation` from our contract, fire the alert immediately instead of
 * waiting for the next poll.
 *
 * Nothing from the client is trusted — only the on-chain receipt is read.
 */
export async function ingestTransaction(
  txHash: Hex,
): Promise<{ delivered: number; found: number; status: string }> {
  if (!donationsAddress) return { delivered: 0, found: 0, status: "not-configured" };

  const receipt = await publicClient.getTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") {
    return { delivered: 0, found: 0, status: "tx-reverted" };
  }

  const parsed = parseEventLogs({
    abi: streamoDonationsAbi,
    eventName: "Donation",
    logs: receipt.logs,
  });

  // parseEventLogs matches by topic, so a look-alike event from an unrelated
  // contract would decode fine. Pin it to our address.
  const ours = parsed.filter((log) => log.address.toLowerCase() === donationsAddress);

  let delivered = 0;
  for (const log of ours) {
    const alert = toAlert(log as unknown as DonationLog, "instant");
    if (alert && deliver(alert, true)) delivered += 1;
  }

  return { delivered, found: ours.length, status: "ok" };
}

export function watcherStatus() {
  const cursor = store.cursor;
  const head = state.headBlock ? BigInt(state.headBlock) : null;
  return {
    running: state.running,
    configured: donationsAddress !== null,
    contract: donationsAddress,
    startBlock: startBlock?.toString() ?? null,
    cursorBlock: cursor?.toString() ?? null,
    headBlock: state.headBlock,
    blocksBehind: cursor !== null && head !== null ? (head - cursor).toString() : null,
    syncing: state.syncing,
    lastTickAt: state.lastTickAt,
    lastError: state.lastError,
    consecutiveErrors: state.consecutiveErrors,
    processed: state.processed,
    pollIntervalMs: POLL_INTERVAL_MS,
    chunkBlocks: Number(CHUNK_BLOCKS),
  };
}
