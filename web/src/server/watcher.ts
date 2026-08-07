import { formatUnits, getAbiItem, parseEventLogs, type Hex, type Log } from "viem";
import { streamoDonationsAbi } from "@/lib/abi";
import { donationsAddress, tokenFor } from "@/lib/config";
import type { DonationAlert } from "@/lib/types";
import { publicClient } from "./chain";
import { store } from "./store";
import { bus } from "./bus";

/**
 * Watches the chain for `Donation` events and turns them into overlay alerts.
 *
 * Two paths feed the same de-duplicated sink:
 *
 *  1. `poll()` — the source of truth. Scans every block, so a donation shows up
 *     even if the donor closed their tab, paid from a different dapp, or the
 *     browser never reached us.
 *  2. `ingestTransaction()` — the fast path. The donor's browser posts its tx
 *     hash the moment it confirms; we re-read the receipt from the chain before
 *     believing any of it, so this is a latency optimisation, not a trust hole.
 *
 * `store.claim()` guarantees exactly-once delivery no matter which wins.
 */

const donationEvent = getAbiItem({ abi: streamoDonationsAbi, name: "Donation" });

/**
 * The public Monad RPC rejects `eth_getLogs` spans wider than 100 blocks with
 * `-32614: eth_getLogs is limited to a 100 range`. Every scan must be chunked.
 */
const CHUNK_BLOCKS = BigInt(process.env.WATCHER_CHUNK_BLOCKS ?? "100");

/** Re-scan this many already-seen blocks each tick to absorb shallow reorgs. */
const RESCAN_OVERLAP = BigInt(process.env.WATCHER_RESCAN_OVERLAP ?? "5");

/** Ceiling on chunks per tick so a cold start can't hammer the RPC. */
const MAX_CHUNKS_PER_TICK = Number(process.env.WATCHER_MAX_CHUNKS_PER_TICK ?? "20");

const POLL_INTERVAL_MS = Number(process.env.WATCHER_POLL_MS ?? "1000");

/** On a first run with no cursor, how far back to look. 0 = only new donations. */
const BACKFILL_BLOCKS = BigInt(process.env.WATCHER_BACKFILL_BLOCKS ?? "0");

type WatcherState = {
  running: boolean;
  timer: NodeJS.Timeout | null;
  lastError: string | null;
  lastTickAt: number | null;
  consecutiveErrors: number;
  processed: number;
};

const globalRef = globalThis as unknown as { __streamoWatcher?: WatcherState };
const state: WatcherState = (globalRef.__streamoWatcher ??= {
  running: false,
  timer: null,
  lastError: null,
  lastTickAt: null,
  consecutiveErrors: 0,
  processed: 0,
});

type DonationLog = Log<bigint, number, false, typeof donationEvent>;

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
 * Returns true if this call was the one that delivered the alert.
 */
function deliver(alert: DonationAlert): boolean {
  if (!store.claim(alert.key)) return false;
  store.record(alert);
  bus.publish(alert);
  state.processed += 1;
  console.log(
    `[streamo/watcher] ${alert.source} donation #${alert.id} ` +
      `${alert.amountFormatted} ${alert.symbol} -> ${alert.handle || alert.streamer} ` +
      `from ${alert.name}`,
  );
  return true;
}

async function scanRange(fromBlock: bigint, toBlock: bigint): Promise<number> {
  if (!donationsAddress) return 0;
  const logs = await publicClient.getLogs({
    address: donationsAddress,
    event: donationEvent,
    fromBlock,
    toBlock,
  });

  let delivered = 0;
  for (const log of logs) {
    const alert = toAlert(log as DonationLog, "chain");
    if (alert && deliver(alert)) delivered += 1;
  }
  return delivered;
}

async function tick() {
  if (!donationsAddress) return;

  const latest = await publicClient.getBlockNumber();

  let cursor = store.cursor;
  if (cursor === null) {
    cursor = latest > BACKFILL_BLOCKS ? latest - BACKFILL_BLOCKS : 0n;
    store.setCursor(cursor);
    console.log(`[streamo/watcher] cold start, cursor set to block ${cursor}`);
  }

  if (latest <= cursor) return;

  // Step back a few blocks so a shallow reorg can't strand a log we skipped.
  // Re-reading already-claimed keys is free — `deliver` drops them.
  const overlapStart = cursor + 1n - RESCAN_OVERLAP;
  let from = overlapStart > 0n ? overlapStart : 0n;

  let chunks = 0;
  let highest = cursor;

  while (from <= latest && chunks < MAX_CHUNKS_PER_TICK) {
    const to = from + CHUNK_BLOCKS - 1n < latest ? from + CHUNK_BLOCKS - 1n : latest;
    await scanRange(from, to);
    if (to > highest) highest = to;
    from = to + 1n;
    chunks += 1;
  }

  // Only ever move the cursor forward, never back onto the overlap window.
  if (highest > cursor) store.setCursor(highest);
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
      // Exponential-ish backoff while the RPC is unhappy, capped at 15s.
      const delay =
        state.consecutiveErrors === 0
          ? POLL_INTERVAL_MS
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
    if (alert && deliver(alert)) delivered += 1;
  }

  return { delivered, found: ours.length, status: "ok" };
}

export function watcherStatus() {
  return {
    running: state.running,
    configured: donationsAddress !== null,
    contract: donationsAddress,
    cursorBlock: store.cursor?.toString() ?? null,
    lastTickAt: state.lastTickAt,
    lastError: state.lastError,
    consecutiveErrors: state.consecutiveErrors,
    processed: state.processed,
    pollIntervalMs: POLL_INTERVAL_MS,
    chunkBlocks: Number(CHUNK_BLOCKS),
  };
}
