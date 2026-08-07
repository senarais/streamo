import type { DonationAlert } from "@/lib/types";

/**
 * In-process fan-out from the chain watcher to every open SSE connection.
 *
 * Routing is by *channel*, and every alert is published on two of them:
 *
 *   addr:0xabc…   — the streamer's address
 *   handle:sena   — the streamer's handle
 *
 * The `Donation` event carries the handle alongside the address, so the SSE
 * route never has to resolve one into the other with an `eth_call`. That also
 * means an overlay opened at /overlay/sena keeps working before the contract is
 * even deployed, which is what makes the Test Alert button useful on day one.
 */

type Listener = (alert: DonationAlert) => void;

/** Normalise a URL segment into a channel id. Addresses and handles are distinct. */
export function channelFor(streamerOrHandle: string): string {
  const value = streamerOrHandle.trim().toLowerCase();
  return /^0x[0-9a-f]{40}$/.test(value) ? `addr:${value}` : `handle:${value}`;
}

function channelsOf(alert: DonationAlert): string[] {
  const channels = [`addr:${alert.streamer.toLowerCase()}`];
  if (alert.handle) channels.push(`handle:${alert.handle.toLowerCase()}`);
  return channels;
}

class AlertBus {
  private listeners = new Map<string, Set<Listener>>();

  subscribe(channel: string, listener: Listener): () => void {
    let set = this.listeners.get(channel);
    if (!set) {
      set = new Set();
      this.listeners.set(channel, set);
    }
    set.add(listener);

    return () => {
      const current = this.listeners.get(channel);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.listeners.delete(channel);
    };
  }

  publish(alert: DonationAlert) {
    // A dashboard preview open next to OBS would otherwise receive the alert
    // twice — once per channel — so deliver to each listener at most once.
    const seen = new Set<Listener>();
    for (const channel of channelsOf(alert)) {
      const set = this.listeners.get(channel);
      if (!set) continue;
      for (const listener of set) {
        if (seen.has(listener)) continue;
        seen.add(listener);
        try {
          listener(alert);
        } catch (err) {
          // One wedged overlay connection must not block the others.
          console.error("[streamo/bus] listener threw:", err);
        }
      }
    }
  }

  /** Live connection count, surfaced by /api/status when an overlay looks dead. */
  listenerCount(channel?: string): number {
    if (channel) return this.listeners.get(channel)?.size ?? 0;
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }

  channels(): string[] {
    return [...this.listeners.keys()];
  }

  /**
   * Listener count per channel. The dashboard needs this to say "your overlay is
   * connected" truthfully — a bare list of channel names can't distinguish one
   * OBS source from three, nor whose overlay is actually attached.
   */
  channelCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const [channel, set] of this.listeners) counts[channel] = set.size;
    return counts;
  }
}

const globalRef = globalThis as unknown as { __streamoBus?: AlertBus };
export const bus: AlertBus = (globalRef.__streamoBus ??= new AlertBus());
