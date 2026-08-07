import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { DonationAlert, StreamerProfile, StreamerSettings } from "@/lib/types";
import { defaultSettings } from "@/lib/types";

/**
 * File-backed projection of the contract's event log.
 *
 * Deliberately not a database: there is exactly one writer (the watcher) and a
 * handful of records, and a single JSON file survives restarts without asking
 * the user to provision anything.
 *
 * Nothing in here is authoritative — every field is rebuilt by replaying
 * `Donation` and `StreamerRegistered` events from the chain, so deleting the
 * file is always safe and never invents data. That is what lets the dashboard
 * show real history instead of only what happened since the last boot.
 *
 * Writes go through a temp file + rename so a crash mid-write can never leave a
 * truncated JSON that would wipe the block cursor on next boot.
 */

const DATA_FILE = resolve(
  process.env.STREAMO_DATA_DIR?.trim() || resolve(process.cwd(), ".streamo"),
  "state.json",
);

/** Keep de-dup keys bounded; far more than a stream could ever produce. */
const MAX_SEEN = 20_000;
const MAX_DONATIONS = 2_000;

type Persisted = {
  /** Schema tag — a bump discards an incompatible projection and re-syncs. */
  version: number;
  cursorBlock: string | null;
  seen: string[];
  donations: DonationAlert[];
  streamers: Record<string, StreamerProfile>;
  settings: Record<string, StreamerSettings>;
};

const SCHEMA_VERSION = 2;

function emptyState(): Persisted {
  return {
    version: SCHEMA_VERSION,
    cursorBlock: null,
    seen: [],
    donations: [],
    streamers: {},
    settings: {},
  };
}

function load(): Persisted {
  try {
    if (!existsSync(DATA_FILE)) return emptyState();
    const parsed = JSON.parse(readFileSync(DATA_FILE, "utf8")) as Partial<Persisted>;

    // An older projection has no streamer index. Rather than serve a half-built
    // directory, drop everything except user settings and let the watcher
    // rebuild from the chain — the data is all still there in the event log.
    if (parsed.version !== SCHEMA_VERSION) {
      console.warn("[streamo/store] state schema changed, re-syncing from chain");
      const fresh = emptyState();
      if (parsed.settings && typeof parsed.settings === "object") fresh.settings = parsed.settings;
      return fresh;
    }

    return {
      version: SCHEMA_VERSION,
      cursorBlock: parsed.cursorBlock ?? null,
      seen: Array.isArray(parsed.seen) ? parsed.seen : [],
      donations: Array.isArray(parsed.donations) ? parsed.donations : [],
      streamers: parsed.streamers && typeof parsed.streamers === "object" ? parsed.streamers : {},
      settings: parsed.settings && typeof parsed.settings === "object" ? parsed.settings : {},
    };
  } catch (err) {
    // A corrupt file must not take the overlay down — start clean and say so.
    console.error("[streamo/store] could not read state, starting fresh:", err);
    return emptyState();
  }
}

class Store {
  private state: Persisted;
  /** Mirror of `state.seen` for O(1) membership checks. */
  private seenSet: Set<string>;
  private flushTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.state = load();
    this.seenSet = new Set(this.state.seen);
  }

  // -- de-duplication -------------------------------------------------

  /**
   * Atomically claim an event key. Returns false if it was already handled.
   *
   * Must stay synchronous: the watcher and the /api/notify instant path race
   * for the same donation, and an `await` between the check and the insert
   * would let both win and fire the alert twice.
   */
  claim(key: string): boolean {
    if (this.seenSet.has(key)) return false;
    this.seenSet.add(key);
    this.state.seen.push(key);
    if (this.state.seen.length > MAX_SEEN) {
      const dropped = this.state.seen.splice(0, this.state.seen.length - MAX_SEEN);
      for (const k of dropped) this.seenSet.delete(k);
    }
    this.scheduleFlush();
    return true;
  }

  hasSeen(key: string): boolean {
    return this.seenSet.has(key);
  }

  // -- block cursor ---------------------------------------------------

  get cursor(): bigint | null {
    return this.state.cursorBlock === null ? null : BigInt(this.state.cursorBlock);
  }

  setCursor(block: bigint) {
    this.state.cursorBlock = block.toString();
    this.scheduleFlush();
  }

  // -- streamer directory ---------------------------------------------

  /** Upsert from a `StreamerRegistered` event. Handles are already normalised. */
  registerStreamer(handle: string, address: string, registeredAt: number) {
    const key = handle.toLowerCase();
    const existing = this.state.streamers[key];
    this.state.streamers[key] = {
      handle: key,
      address: address.toLowerCase(),
      registeredAt,
      donationCount: existing?.donationCount ?? 0,
      totalsBySymbol: existing?.totalsBySymbol ?? {},
    };
    this.scheduleFlush();
  }

  streamers(): StreamerProfile[] {
    return Object.values(this.state.streamers).sort(
      (a, b) => b.donationCount - a.donationCount || a.registeredAt - b.registeredAt,
    );
  }

  streamer(handleOrAddress: string): StreamerProfile | null {
    const needle = handleOrAddress.toLowerCase();
    return (
      this.state.streamers[needle] ??
      Object.values(this.state.streamers).find((s) => s.address === needle) ??
      null
    );
  }

  // -- donation history -----------------------------------------------

  record(alert: DonationAlert) {
    this.state.donations.unshift(alert);
    if (this.state.donations.length > MAX_DONATIONS) {
      this.state.donations.length = MAX_DONATIONS;
    }

    // Running totals live outside the (capped) history so a busy streamer's
    // lifetime figures stay correct after old rows age out.
    const key = alert.handle?.toLowerCase();
    if (key && this.state.streamers[key]) {
      const profile = this.state.streamers[key];
      profile.donationCount += 1;
      const current = profile.totalsBySymbol[alert.symbol];
      profile.totalsBySymbol[alert.symbol] = {
        amount: (BigInt(current?.amount ?? "0") + BigInt(alert.amount)).toString(),
        decimals: alert.decimals,
      };
    }

    this.scheduleFlush();
  }

  /** Newest first. `streamer` matches either the handle or the address. */
  history(streamer?: string, limit = 50): DonationAlert[] {
    const needle = streamer?.toLowerCase();
    const rows = needle
      ? this.state.donations.filter((d) => d.streamer === needle || d.handle === needle)
      : this.state.donations;
    return rows.slice(0, limit);
  }

  // -- per-streamer overlay settings ----------------------------------

  settings(handle: string): StreamerSettings {
    return { ...defaultSettings, ...this.state.settings[handle.toLowerCase()] };
  }

  saveSettings(handle: string, patch: Partial<StreamerSettings>): StreamerSettings {
    const key = handle.toLowerCase();
    const next = { ...this.settings(key), ...patch };
    this.state.settings[key] = next;
    this.scheduleFlush();
    return next;
  }

  // -- persistence ----------------------------------------------------

  /** Coalesce bursts of writes into one flush per 300ms. */
  private scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, 300);
    // Never hold the process open just to write state.
    this.flushTimer.unref?.();
  }

  flush() {
    try {
      mkdirSync(dirname(DATA_FILE), { recursive: true });
      const tmp = `${DATA_FILE}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.state));
      renameSync(tmp, DATA_FILE);
    } catch (err) {
      console.error("[streamo/store] flush failed:", err);
    }
  }
}

// `next dev` hot-reloads modules; without a global the cursor and de-dup set
// would reset on every edit and replay old donations as new alerts.
const globalRef = globalThis as unknown as { __streamoStore?: Store };
export const store: Store = (globalRef.__streamoStore ??= new Store());
