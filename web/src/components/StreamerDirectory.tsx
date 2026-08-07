"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { formatUnits } from "viem";
import type { StreamerProfile } from "@/lib/types";

/**
 * Streamers discovered from the contract's `StreamerRegistered` events.
 *
 * This is a projection of the chain, not a curated list — anyone who registers
 * a handle appears here automatically, and clearing the server's state file
 * simply rebuilds it from the event log.
 */
export function StreamerDirectory() {
  const [streamers, setStreamers] = useState<StreamerProfile[] | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [configured, setConfigured] = useState(true);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const res = await fetch("/api/streamers", { cache: "no-store" });
        const data = (await res.json()) as {
          streamers: StreamerProfile[];
          syncing: boolean;
          configured: boolean;
        };
        if (cancelled) return;
        setStreamers(data.streamers);
        setSyncing(data.syncing);
        setConfigured(data.configured);
      } catch {
        if (!cancelled) setStreamers([]);
      }
    };

    void load();
    // Keep polling while the initial replay is still running so a newly
    // registered handle shows up without the visitor reloading.
    const timer = setInterval(load, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  if (!configured) {
    return (
      <div className="empty">
        Kontrak belum dikonfigurasi. Isi <code>NEXT_PUBLIC_DONATIONS_ADDRESS</code> di{" "}
        <code>web/.env.local</code>, lalu restart server.
      </div>
    );
  }

  if (streamers === null) {
    return <div className="empty">Memuat daftar streamer…</div>;
  }

  if (streamers.length === 0) {
    return (
      <div className="empty">
        {syncing
          ? "Masih membaca riwayat dari chain…"
          : "Belum ada streamer yang mendaftar. Jadilah yang pertama lewat Dashboard."}
      </div>
    );
  }

  return (
    <div className="streamer-list">
      {streamers.map((s) => (
        <Link key={s.handle} href={`/donate/${s.handle}`} className="streamer-card">
          <div className="streamer-handle">@{s.handle}</div>
          <div className="streamer-meta">
            {s.donationCount === 0
              ? "belum ada donasi"
              : `${s.donationCount} donasi · ${summarise(s)}`}
          </div>
        </Link>
      ))}
    </div>
  );
}

/** "12.5 MON · 250 mUSDC" — capped at two tokens so cards stay one line. */
function summarise(s: StreamerProfile): string {
  const parts = Object.entries(s.totalsBySymbol).map(([symbol, total]) => {
    const value = formatUnits(BigInt(total.amount), total.decimals).replace(/\.?0+$/, "");
    return `${value} ${symbol}`;
  });
  if (parts.length <= 2) return parts.join(" · ");
  return `${parts.slice(0, 2).join(" · ")} +${parts.length - 2}`;
}
