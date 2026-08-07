import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { DonationAlert, StreamerSettings } from "@/lib/types";
import { defaultSettings } from "@/lib/types";

/**
 * Tiny file-backed store. Deliberately not a database: a streamer's alert box
 * has one writer (this process) and a handful of records, and a single JSON file
 * survives `next dev` restarts without any setup step for the user.
 *
 * Writes go through a temp file + rename so a crash mid-write can never leave a
 * truncated JSON that would wipe the block cursor on next boot.
 */

const DATA_FILE = resolve(
  process.env.STREAMO_DATA_DIR?.trim() || resolve(process.cwd(), ".streamo"),
  "state.json",
);

/** Keep de-dup keys bounded; far more than a stream could ever produce in a session. */
const MAX_SEEN = 5_000;
const MAX_DONATIONS = 500;

type Persisted = {
  cursorBlock: string | null;
  seen: string[];
  donations: DonationAlert[];
  settings: Record<string, StreamerSettings>;
};

function emptyState(): Persisted {
  return { cursorBlock: null, seen: [], donations: [], settings: {} };
}

function load(): Persisted {
  try {
    if (!existsSync(DATA_FILE)) return emptyState();
    const parsed = JSON.parse(readFileSync(DATA_FILE, "utf8")) as Partial<Persisted>;
    return {
      cursorBlock: parsed.cursorBlock ?? null,
      seen: Array.isArray(parsed.seen) ? parsed.seen : [],
      donations: Array.isArray(parsed.donations) ? parsed.donations : [],
      settings: parsed.settings && typeof parsed.settings === "object" ? parsed.settings : {},
    };
  } catch (err) {
    // A corrupt file must not take the whole overlay down — start clean and say so.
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
   * Atomically claim a donation key. Returns false if it was already handled.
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

  // -- donation history -----------------------------------------------

  record(alert: DonationAlert) {
    this.state.donations.unshift(alert);
    if (this.state.donations.length > MAX_DONATIONS) {
      this.state.donations.length = MAX_DONATIONS;
    }
    this.scheduleFlush();
  }

  /** Newest first. `streamer` is matched case-insensitively against the address. */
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

  /** Coalesce bursts of writes into one fsync-ish flush per 300ms. */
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
