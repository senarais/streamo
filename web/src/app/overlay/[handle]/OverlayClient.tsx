"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DonationAlert, StreamerSettings } from "@/lib/types";
import { defaultSettings } from "@/lib/types";
import styles from "./overlay.module.css";

/**
 * The OBS Browser Source page.
 *
 * Design constraints that shaped this component:
 *
 *  - Alerts must never overlap. Two donations landing in the same block would
 *    otherwise talk over each other, so everything runs through a strict queue.
 *  - OBS's CEF has no speech engine, so TTS audio comes from /api/tts as real
 *    bytes; `speechSynthesis` is only a fallback for regular browsers.
 *  - Every audio step is timeout-guarded. A chime that never fires `ended`
 *    (blocked autoplay, decode failure) must not wedge the queue forever.
 */

type Props = { handle: string };

type ConnectionState = "connecting" | "live" | "error";

/** Hard ceiling on any single audio step, so the queue always drains. */
const AUDIO_TIMEOUT_MS = 30_000;
const CHIME_URL = "/sounds/alert.wav";

function speechFor(alert: DonationAlert, lang: string): string {
  // Indonesian reads "1,5" naturally and "1.5" as "satu titik lima".
  const amount = lang.startsWith("id")
    ? alert.amountFormatted.replace(".", ",")
    : alert.amountFormatted;

  const headline = lang.startsWith("id")
    ? `${alert.name} telah donasi ${amount} ${alert.symbol}`
    : `${alert.name} donated ${amount} ${alert.symbol}`;

  return alert.message.trim() ? `${headline}. ${alert.message.trim()}` : headline;
}

export default function OverlayClient({ handle }: Props) {
  const [current, setCurrent] = useState<DonationAlert | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [stats, setStats] = useState({ received: 0, shown: 0, lastTts: "-" });
  /** Mirrors the queue for display only — refs are not reactive, so the debug
   *  panel would otherwise show a length frozen at its first render. */
  const [queueLen, setQueueLen] = useState(0);

  /**
   * Server-provided settings are held twice on purpose:
   *  - `settings` drives rendering and must be reactive.
   *  - `settingsRef` is read inside the async playback loop, where a stale
   *    closure would silently apply the previous settings to a live alert.
   */
  const [settings, setSettings] = useState<StreamerSettings>(defaultSettings);
  const settingsRef = useRef<StreamerSettings>(defaultSettings);

  const queueRef = useRef<DonationAlert[]>([]);
  const playingRef = useRef(false);
  const seenRef = useRef<Set<string>>(new Set());

  // Query params let a streamer tune the overlay straight from the OBS URL
  // without touching the dashboard: ?lang=en&hold=4000&volume=0.5&tts=0
  const params = useMemo(() => {
    if (typeof window === "undefined") return new URLSearchParams();
    return new URLSearchParams(window.location.search);
  }, []);

  const debug = params.get("debug") === "1";

  /** Layer URL overrides on top of whatever the server sent. */
  const withOverrides = useCallback(
    (base: StreamerSettings): StreamerSettings => {
      const num = (key: string, fallback: number) => {
        const raw = params.get(key);
        if (raw === null) return fallback;
        const parsed = Number(raw);
        return Number.isFinite(parsed) ? parsed : fallback;
      };
      const bool = (key: string, fallback: boolean) => {
        const raw = params.get(key);
        if (raw === null) return fallback;
        return raw !== "0" && raw !== "false";
      };

      return {
        ...base,
        ttsEnabled: bool("tts", base.ttsEnabled),
        soundEnabled: bool("sound", base.soundEnabled),
        ttsLang: params.get("lang") ?? base.ttsLang,
        holdMs: num("hold", base.holdMs),
        volume: Math.min(Math.max(num("volume", base.volume), 0), 1),
      };
    },
    [params],
  );

  /** Play a URL to completion. Resolves on end, error, or timeout — never hangs. */
  const playUrl = useCallback((src: string, volume: number): Promise<void> => {
    return new Promise((resolve) => {
      const audio = new Audio(src);
      audio.volume = volume;
      audio.preload = "auto";

      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, AUDIO_TIMEOUT_MS);

      audio.addEventListener("ended", finish);
      audio.addEventListener("error", finish);

      audio.play().then(
        () => setAudioBlocked(false),
        (err: unknown) => {
          // NotAllowedError == autoplay policy. Surface a click target instead
          // of silently running a muted stream.
          const name = (err as { name?: string })?.name;
          if (name === "NotAllowedError") setAudioBlocked(true);
          finish();
        },
      );
    });
  }, []);

  /** Browser-native speech. Works in Chrome/Firefox, usually a no-op in OBS. */
  const speakFallback = useCallback((text: string, lang: string, volume: number): Promise<void> => {
    return new Promise((resolve) => {
      if (typeof window === "undefined" || !window.speechSynthesis) return resolve();

      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, AUDIO_TIMEOUT_MS);

      try {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = lang.startsWith("id") ? "id-ID" : lang;
        utterance.volume = volume;
        utterance.onend = finish;
        utterance.onerror = finish;
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(utterance);
      } catch {
        finish();
      }
    });
  }, []);

  const speak = useCallback(
    async (alert: DonationAlert, active: StreamerSettings) => {
      const text = speechFor(alert, active.ttsLang);
      const url = `/api/tts?text=${encodeURIComponent(text)}&lang=${encodeURIComponent(active.ttsLang)}`;

      try {
        // Fetched rather than handed straight to <audio> so a 503 routes to the
        // fallback instead of the element failing to decode a JSON error body.
        const res = await fetch(url);
        if (res.ok) {
          const blob = await res.blob();
          const objectUrl = URL.createObjectURL(blob);
          setStats((s) => ({ ...s, lastTts: res.headers.get("X-TTS-Provider") ?? "server" }));
          try {
            await playUrl(objectUrl, active.volume);
          } finally {
            URL.revokeObjectURL(objectUrl);
          }
          return;
        }
        setStats((s) => ({ ...s, lastTts: `http ${res.status} -> browser` }));
      } catch {
        setStats((s) => ({ ...s, lastTts: "fetch failed -> browser" }));
      }

      await speakFallback(text, active.ttsLang, active.volume);
    },
    [playUrl, speakFallback],
  );

  const drain = useCallback(async () => {
    if (playingRef.current) return;
    playingRef.current = true;

    try {
      while (queueRef.current.length > 0) {
        const alert = queueRef.current.shift()!;
        setQueueLen(queueRef.current.length);
        const active = withOverrides(settingsRef.current);

        setLeaving(false);
        setCurrent(alert);
        setStats((s) => ({ ...s, shown: s.shown + 1 }));

        if (active.soundEnabled) {
          await playUrl(CHIME_URL, active.volume);
        } else {
          // Still give the card a beat to animate in.
          await new Promise((r) => setTimeout(r, 600));
        }

        if (active.ttsEnabled) {
          await speak(alert, active);
        }

        await new Promise((r) => setTimeout(r, Math.max(active.holdMs, 0)));

        setLeaving(true);
        await new Promise((r) => setTimeout(r, 340)); // matches pop-out duration
        setCurrent(null);
        setLeaving(false);

        // A breath between back-to-back alerts so they read as separate events.
        await new Promise((r) => setTimeout(r, 250));
      }
    } finally {
      playingRef.current = false;
    }
  }, [playUrl, speak, withOverrides]);

  const enqueue = useCallback(
    (alert: DonationAlert) => {
      // The instant-notify path and the block poller can both surface the same
      // donation if the server restarted between them; keep the overlay honest.
      if (seenRef.current.has(alert.key)) return;
      seenRef.current.add(alert.key);

      const active = withOverrides(settingsRef.current);
      const min = active.minAmountByToken?.[alert.symbol];
      if (min) {
        try {
          if (BigInt(alert.amount) < BigInt(min)) return;
        } catch {
          /* malformed threshold — show the alert rather than swallow it */
        }
      }

      setStats((s) => ({ ...s, received: s.received + 1 }));
      queueRef.current.push(alert);
      setQueueLen(queueRef.current.length);
      void drain();
    },
    [drain, withOverrides],
  );

  useEffect(() => {
    const source = new EventSource(`/api/stream/${encodeURIComponent(handle)}`);

    source.addEventListener("ready", (event) => {
      setConnection("live");
      try {
        const payload = JSON.parse((event as MessageEvent).data) as {
          settings?: StreamerSettings;
        };
        if (payload.settings) {
          settingsRef.current = payload.settings;
          setSettings(payload.settings);
        }
      } catch {
        /* keep defaults */
      }
    });

    source.addEventListener("donation", (event) => {
      try {
        enqueue(JSON.parse((event as MessageEvent).data) as DonationAlert);
      } catch (err) {
        console.error("[streamo/overlay] bad donation payload", err);
      }
    });

    // EventSource reconnects on its own; this only reflects the state visually
    // so `?debug=1` shows a red dot while the server is down.
    source.onopen = () => setConnection("live");
    source.onerror = () => setConnection("error");

    return () => source.close();
  }, [handle, enqueue]);

  // Any interaction satisfies the autoplay gate for the rest of the session.
  useEffect(() => {
    if (!audioBlocked) return;
    const unlock = () => {
      void new Audio(CHIME_URL)
        .play()
        .then(() => setAudioBlocked(false))
        .catch(() => {});
    };
    window.addEventListener("click", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("click", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, [audioBlocked]);

  const shown = withOverrides(settings);

  return (
    <div className={styles.stage}>
      {current && (
        <div className={`${styles.card} ${leaving ? styles.leaving : ""}`}>
          <div className={styles.headline}>
            <span className={styles.donor}>{current.name}</span> telah donasi{" "}
            <span className={styles.amount}>
              {current.amountFormatted} {current.symbol}
            </span>
          </div>
          {current.message.trim() && <div className={styles.message}>{current.message}</div>}
          {current.source === "test" && <div className={styles.badge}>test alert</div>}
        </div>
      )}

      {audioBlocked && (
        <button className={styles.audioGate} onClick={() => setAudioBlocked(false)}>
          🔇 Klik untuk mengaktifkan audio
        </button>
      )}

      {debug && (
        <div className={styles.debug}>
          {`channel : ${handle}
sse     : `}
          <span className={connection === "live" ? "" : styles.bad}>{connection}</span>
          {`
received: ${stats.received}   shown: ${stats.shown}   queued: ${queueLen}
tts     : ${shown.ttsEnabled ? shown.ttsLang : "off"} (${stats.lastTts})
sound   : ${shown.soundEnabled ? `on @ ${Math.round(shown.volume * 100)}%` : "off"}
hold    : ${shown.holdMs}ms
audio   : `}
          <span className={audioBlocked ? styles.bad : ""}>
            {audioBlocked ? "BLOCKED" : "ok"}
          </span>
        </div>
      )}
    </div>
  );
}
