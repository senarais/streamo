/**
 * The alert payload shared by the watcher, the SSE stream and the OBS overlay.
 *
 * All numeric on-chain values are strings: this object crosses a JSON boundary
 * and BigInt is not JSON-serialisable.
 */
export type DonationAlert = {
  /** Stable de-duplication key: `${txHash}:${logIndex}`, or `test:*` for previews. */
  key: string;
  /** On-chain donation id from the contract's counter. `0` for test alerts. */
  id: string;
  /** Recipient address, lowercased. The SSE routing key. */
  streamer: string;
  handle: string;
  donor: string;
  /** ERC-20 address, or null for native MON. */
  token: string | null;
  symbol: string;
  decimals: number;
  /** Gross amount in base units (wei-equivalent). */
  amount: string;
  /** Human-readable amount, already trimmed — e.g. "1.5". */
  amountFormatted: string;
  /** Donor display name, or "Anonymous" when they left it blank. */
  name: string;
  message: string;
  /** Unix seconds, from the contract event (no extra RPC round-trip needed). */
  timestamp: number;
  txHash: string;
  blockNumber: string;
  /** How this alert reached us — useful when debugging a silent overlay. */
  source: "chain" | "instant" | "test";
};

/**
 * A streamer discovered from the contract's `StreamerRegistered` events.
 * Rebuilt from chain on every cold start, so this is never stale invented data.
 */
export type StreamerProfile = {
  handle: string;
  /** Lowercased payout address. */
  address: string;
  /** Unix seconds of the registration block. */
  registeredAt: number;
  /** Number of donations the watcher has seen for this streamer. */
  donationCount: number;
  /** Gross totals in base units, keyed by token symbol. */
  totalsBySymbol: Record<string, { amount: string; decimals: number }>;
};

export type StreamerSettings = {
  /**
   * Alerts below this amount are recorded but never shown on stream, keyed by
   * token symbol. Values are base units (wei-equivalent) so they survive JSON.
   */
  minAmountByToken: Record<string, string>;
  ttsEnabled: boolean;
  /** BCP-47 tag passed to the TTS engine, e.g. "id" or "en". */
  ttsLang: string;
  /** How long the alert card stays on screen after speech ends, in ms. */
  holdMs: number;
  soundEnabled: boolean;
  /** 0..1 */
  volume: number;
};

export const defaultSettings: StreamerSettings = {
  minAmountByToken: {},
  ttsEnabled: true,
  ttsLang: "id",
  holdMs: 2500,
  soundEnabled: true,
  volume: 0.9,
};
