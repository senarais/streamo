"use client";

import { useEffect, useState } from "react";

/**
 * Live system readout, modelled on a broadcast tally.
 *
 * Every lamp reflects a value actually measured this second — never a static
 * "OK". If the RPC is unreachable, the watcher has stalled, or no OBS source is
 * connected, the operator can see it here before going live rather than finding
 * out when a donation silently fails to appear.
 */

type Status = {
  chain: { id: number; name: string; rpcUrl: string };
  rpc: { blockNumber: string | null; error: string | null };
  contract: string | null;
  watcher: {
    running: boolean;
    configured: boolean;
    syncing: boolean;
    blocksBehind: string | null;
    processed: number;
    lastError: string | null;
  };
  overlays: { total: number; byChannel: Record<string, number> };
};

type Lamp = "on" | "warn" | "off";

function Cell({ lamp, label, value }: { lamp: Lamp; label: string; value: string }) {
  return (
    <div className="tally-cell">
      <span className={`lamp lamp-${lamp}`} aria-hidden="true" />
      <div className="tally-body">
        <div className="tally-label">{label}</div>
        <div className="tally-value" title={value}>
          {value}
        </div>
      </div>
    </div>
  );
}

export function TallyStrip({ handle }: { handle?: string }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [reachable, setReachable] = useState(true);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const res = await fetch("/api/status", { cache: "no-store" });
        const data = (await res.json()) as Status;
        if (!cancelled) {
          setStatus(data);
          setReachable(true);
        }
      } catch {
        // The dev server going down is the most common cause; say so plainly
        // instead of freezing the last-known-good values and looking healthy.
        if (!cancelled) setReachable(false);
      }
    };

    void load();
    const timer = setInterval(load, 4000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  if (!reachable) {
    return (
      <div className="tally">
        <Cell lamp="off" label="Server" value="Tidak merespons" />
      </div>
    );
  }

  if (!status) {
    return (
      <div className="tally">
        <Cell lamp="warn" label="Status" value="Memuat…" />
      </div>
    );
  }

  const rpcOk = status.rpc.error === null && status.rpc.blockNumber !== null;

  const watcherLamp: Lamp = !status.watcher.configured
    ? "off"
    : status.watcher.lastError
      ? "off"
      : status.watcher.syncing
        ? "warn"
        : status.watcher.running
          ? "on"
          : "off";

  const watcherValue = !status.watcher.configured
    ? "Kontrak belum diset"
    : status.watcher.lastError
      ? "Error"
      : status.watcher.syncing
        ? `Sinkron… ${status.watcher.blocksBehind ?? "?"} blok`
        : status.watcher.running
          ? `Aktif · ${status.watcher.processed} donasi`
          : "Berhenti";

  // Count only the overlay listening on this streamer's channel, not every
  // connection on the server — otherwise a second streamer's OBS would make
  // this page claim to be connected when it isn't.
  const channelKey = handle
    ? /^0x[0-9a-f]{40}$/i.test(handle)
      ? `addr:${handle.toLowerCase()}`
      : `handle:${handle.toLowerCase()}`
    : null;
  const overlayCount = channelKey
    ? (status.overlays.byChannel[channelKey] ?? 0)
    : status.overlays.total;

  return (
    <div className="tally">
      <Cell
        lamp={rpcOk ? "on" : "off"}
        label="Chain"
        value={rpcOk ? `${status.chain.name} · #${status.rpc.blockNumber}` : "RPC tidak terjangkau"}
      />
      <Cell lamp={watcherLamp} label="Watcher" value={watcherValue} />
      <Cell
        lamp={overlayCount > 0 ? "on" : "off"}
        label="Overlay OBS"
        value={overlayCount > 0 ? `${overlayCount} tersambung` : "Belum tersambung"}
      />
    </div>
  );
}
