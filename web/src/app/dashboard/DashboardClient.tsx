"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useAccount, useConfig, useReadContract, useWriteContract } from "wagmi";
import { formatUnits, parseUnits } from "viem";
import { streamoDonationsAbi } from "@/lib/abi";
import { donationsAddress, activeChain, explorerUrl, gasCeilings, tokens } from "@/lib/config";
import { estimateGasLimit, humanizeRevert } from "@/lib/gas";
import { WalletButton } from "@/components/WalletButton";
import { TallyStrip } from "@/components/TallyStrip";
import type { DonationAlert, StreamerSettings } from "@/lib/types";
import { defaultSettings } from "@/lib/types";

export default function DashboardClient() {
  const config = useConfig();
  // chainId from the account, not useChainId(): the latter reports the config's
  // chain (always Monad here) and would let registration be submitted while the
  // wallet sits on another network. See the note in WalletButton.
  const { address: account, isConnected, chainId } = useAccount();
  const { writeContractAsync } = useWriteContract();

  const [handleInput, setHandleInput] = useState("");
  const [registerState, setRegisterState] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const { data: registeredHandle, refetch: refetchHandle } = useReadContract({
    abi: streamoDonationsAbi,
    address: donationsAddress ?? undefined,
    functionName: "handleOf",
    args: account ? [account] : undefined,
    query: { enabled: Boolean(donationsAddress && account) },
  });

  const handle = (registeredHandle as string | undefined) ?? "";
  const hasHandle = handle.length > 0;

  async function register() {
    if (!donationsAddress || !account) return;
    const candidate = handleInput.trim().toLowerCase();
    if (!/^[a-z0-9_]{3,24}$/.test(candidate)) {
      setRegisterState("Handle harus 3–24 karakter: huruf, angka, atau underscore.");
      return;
    }

    setBusy(true);
    try {
      setRegisterState("Menghitung gas…");
      const gas = await estimateGasLimit({
        config,
        account,
        address: donationsAddress,
        abi: streamoDonationsAbi as never,
        functionName: "register",
        args: [candidate],
        ceiling: gasCeilings.register,
      });

      setRegisterState("Konfirmasi di wallet…");
      const txHash = await writeContractAsync({
        abi: streamoDonationsAbi,
        address: donationsAddress,
        functionName: "register",
        args: [candidate],
        gas,
      });

      setRegisterState("Menunggu konfirmasi di chain…");
      const { waitForTransactionReceipt } = await import("viem/actions");
      await waitForTransactionReceipt(config.getClient({ chainId: activeChain.id }) as never, {
        hash: txHash,
      });

      setRegisterState(`Terdaftar sebagai @${candidate}.`);
      await refetchHandle();
    } catch (err) {
      setRegisterState(humanizeRevert(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {/* Wallet sits above every gate: connecting needs no contract, and a
          streamer must be able to verify their wallet works before spending
          gas on registration. */}
      <TallyStrip handle={hasHandle ? handle : undefined} />

      <div className="panel">
        <h2>Wallet</h2>
        <WalletButton />
      </div>

      {!donationsAddress ? (
        <div className="banner">
          Kontrak belum dikonfigurasi. Isi <code>NEXT_PUBLIC_DONATIONS_ADDRESS</code> di{" "}
          <code>web/.env.local</code>, lalu restart server. Registrasi handle dan donasi belum
          bisa dipakai sampai itu diisi.
        </div>
      ) : (
        <div className="panel">
          <h2>Handle</h2>
          {!isConnected && <p className="note">Hubungkan wallet untuk mendaftarkan handle.</p>}

          {isConnected && hasHandle && (
            <p style={{ margin: 0 }}>
              Wallet ini terdaftar sebagai <code>@{handle}</code>.{" "}
              <a href={`/donate/${handle}`} target="_blank" rel="noreferrer">
                Buka halaman donasi ↗
              </a>
            </p>
          )}

          {isConnected && !hasHandle && (
            <>
              <div className="field">
                <label htmlFor="handle">Handle — huruf kecil, angka, underscore</label>
                <input
                  id="handle"
                  value={handleInput}
                  onChange={(e) => setHandleInput(e.target.value)}
                  placeholder="sena"
                  disabled={busy}
                />
              </div>
              <button onClick={register} disabled={busy || chainId !== activeChain.id}>
                {busy ? "Memproses…" : "Daftarkan handle"}
              </button>
              {chainId !== activeChain.id && (
                <p className="note" style={{ marginTop: 10 }}>
                  Pindah ke {activeChain.name} dulu di panel Wallet.
                </p>
              )}
            </>
          )}

          {registerState && (
            <p className="note" style={{ marginTop: 12 }}>
              {registerState}
            </p>
          )}
        </div>
      )}

      {hasHandle && (
        <>
          <OverlayTools handle={handle} />
          <SettingsPanel handle={handle} />
          <History handle={handle} />
        </>
      )}
    </>
  );
}

/**
 * The origin is browser-only. `useSyncExternalStore` reads it with an explicit
 * server snapshot instead of a setState-in-effect, so SSR renders an empty URL
 * and hydration fills it in without an extra render pass.
 */
const originStore = {
  subscribe: () => () => {},
  getSnapshot: () => window.location.origin,
  getServerSnapshot: () => "",
};

/** The URL a streamer pastes into OBS, plus a zero-cost preview. */
function OverlayTools({ handle }: { handle: string }) {
  const origin = useSyncExternalStore(
    originStore.subscribe,
    originStore.getSnapshot,
    originStore.getServerSnapshot,
  );
  const [testState, setTestState] = useState<string | null>(null);
  const [testAmount, setTestAmount] = useState("1");
  const [testSymbol, setTestSymbol] = useState(tokens[0].symbol);
  const [copied, setCopied] = useState(false);

  const overlayUrl = origin ? `${origin}/overlay/${handle}` : "";

  async function fireTest() {
    setTestState("Mengirim…");
    try {
      const res = await fetch("/api/alerts/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          handle,
          amount: testAmount,
          symbol: testSymbol,
          name: "Test Donatur",
          message: "Ini alert percobaan dari Streamo. Kalau terdengar, TTS sudah jalan.",
        }),
      });
      const data = (await res.json()) as { delivered?: number; error?: string };
      if (!res.ok) {
        setTestState(data.error ?? "Gagal mengirim test alert.");
        return;
      }
      setTestState(
        data.delivered
          ? `Terkirim ke ${data.delivered} overlay.`
          : "Terkirim, tapi belum ada overlay yang tersambung. Buka URL overlay di OBS dulu.",
      );
    } catch (err) {
      setTestState(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="panel">
      <h2>Overlay OBS</h2>

      <div className="field">
        <label htmlFor="overlay-url">URL Browser Source</label>
        <input
          id="overlay-url"
          readOnly
          value={overlayUrl}
          className="mono"
          onFocus={(e) => e.target.select()}
        />
      </div>

      <div className="btn-row">
        <button
          className="secondary"
          disabled={!overlayUrl}
          onClick={async () => {
            await navigator.clipboard.writeText(overlayUrl);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? "Tersalin" : "Salin URL"}
        </button>
        <a
          className="note"
          href={`${overlayUrl}?debug=1`}
          target="_blank"
          rel="noreferrer"
          style={{ alignSelf: "center" }}
        >
          Buka mode debug ↗
        </a>
      </div>

      <p className="note" style={{ marginTop: 14 }}>
        Di OBS: <strong>Sources → + → Browser</strong>, ukuran <strong>1920×1080</strong>, centang{" "}
        <strong>Control audio via OBS</strong>, dan matikan{" "}
        <strong>Shutdown source when not visible</strong>.
      </p>

      <hr className="divider" />

      <h2>Test alert</h2>
      <p className="note" style={{ marginTop: -6 }}>
        Tanpa transaksi on-chain. Dipakai untuk menyetel posisi, volume, dan memastikan TTS bunyi.
      </p>

      <div className="row" style={{ marginTop: 14 }}>
        <div className="field">
          <label htmlFor="t-amount">Jumlah</label>
          <input id="t-amount" value={testAmount} onChange={(e) => setTestAmount(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="t-symbol">Token</label>
          <select id="t-symbol" value={testSymbol} onChange={(e) => setTestSymbol(e.target.value)}>
            {tokens.map((t) => (
              <option key={t.symbol} value={t.symbol}>
                {t.symbol}
              </option>
            ))}
          </select>
        </div>
      </div>

      <button onClick={fireTest}>Kirim test alert</button>
      {testState && (
        <p className="note" style={{ marginTop: 12 }}>
          {testState}
        </p>
      )}
    </div>
  );
}

function SettingsPanel({ handle }: { handle: string }) {
  const [settings, setSettings] = useState<StreamerSettings>(defaultSettings);
  const [saved, setSaved] = useState(false);
  const [minError, setMinError] = useState<string | null>(null);

  useEffect(() => {
    void fetch(`/api/settings/${handle}`)
      .then((r) => r.json())
      .then((d: { settings?: StreamerSettings }) => d.settings && setSettings(d.settings))
      .catch(() => {});
  }, [handle]);

  const save = useCallback(
    async (patch: Partial<StreamerSettings>) => {
      setSettings((prev) => ({ ...prev, ...patch }));
      await fetch(`/api/settings/${handle}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 1200);
    },
    [handle],
  );

  /**
   * Thresholds are stored in base units so the overlay can compare them against
   * raw event amounts with BigInt — no float rounding on money.
   */
  const saveMinimum = useCallback(
    (symbol: string, decimals: number, human: string) => {
      const trimmed = human.trim();
      const next = { ...settings.minAmountByToken };

      if (trimmed === "" || Number(trimmed) === 0) {
        delete next[symbol];
      } else {
        try {
          next[symbol] = parseUnits(trimmed, decimals).toString();
        } catch {
          setMinError(`Nilai "${trimmed}" tidak valid untuk ${symbol}.`);
          return;
        }
      }
      setMinError(null);
      void save({ minAmountByToken: next });
    },
    [save, settings.minAmountByToken],
  );

  return (
    <div className="panel">
      <h2>
        Pengaturan alert{" "}
        {saved && <span style={{ color: "var(--signal)", marginLeft: 8 }}>tersimpan</span>}
      </h2>
      <p className="note" style={{ marginTop: -6 }}>
        Berlaku untuk overlay yang tersambung berikutnya. Refresh Browser Source di OBS setelah
        mengubah.
      </p>

      <div className="row" style={{ marginTop: 16 }}>
        <div className="field">
          <label htmlFor="lang">Bahasa TTS</label>
          <select
            id="lang"
            value={settings.ttsLang}
            onChange={(e) => void save({ ttsLang: e.target.value })}
          >
            <option value="id">Indonesia</option>
            <option value="en">English</option>
            <option value="ja">日本語</option>
            <option value="ko">한국어</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="hold">Tahan di layar (ms)</label>
          <input
            id="hold"
            type="number"
            value={settings.holdMs}
            onChange={(e) => void save({ holdMs: Number(e.target.value) })}
          />
        </div>
        <div className="field">
          <label htmlFor="volume">Volume · {Math.round(settings.volume * 100)}%</label>
          <input
            id="volume"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={settings.volume}
            onChange={(e) => void save({ volume: Number(e.target.value) })}
          />
        </div>
      </div>

      <div className="btn-row" style={{ marginBottom: 4 }}>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.ttsEnabled}
            onChange={(e) => void save({ ttsEnabled: e.target.checked })}
          />
          Bacakan pesan (TTS)
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.soundEnabled}
            onChange={(e) => void save({ soundEnabled: e.target.checked })}
          />
          Bunyikan chime
        </label>
      </div>

      <hr className="divider" />

      <h2>Minimum tampil</h2>
      <p className="note" style={{ marginTop: -6 }}>
        Donasi di bawah nilai ini tetap tercatat di riwayat, tapi tidak memicu alert di stream.
        Kosongkan untuk menampilkan semua.
      </p>

      <div className="row" style={{ marginTop: 14 }}>
        {tokens.map((t) => {
          const raw = settings.minAmountByToken?.[t.symbol];
          const shown = raw ? formatUnits(BigInt(raw), t.decimals).replace(/\.?0+$/, "") : "";
          return (
            <div className="field" key={t.symbol}>
              <label htmlFor={`min-${t.symbol}`}>Minimum {t.symbol}</label>
              <input
                id={`min-${t.symbol}`}
                defaultValue={shown}
                placeholder="0"
                inputMode="decimal"
                // Committed on blur rather than per keystroke: saving mid-typing
                // would write "0." and reject a value the streamer is still typing.
                onBlur={(e) => saveMinimum(t.symbol, t.decimals, e.target.value)}
              />
            </div>
          );
        })}
      </div>
      {minError && <div className="error">{minError}</div>}
    </div>
  );
}

function History({ handle }: { handle: string }) {
  const [rows, setRows] = useState<DonationAlert[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch(`/api/donations/${handle}`)
        .then((r) => r.json())
        .then((d: { donations?: DonationAlert[] }) => {
          if (!cancelled) setRows(d.donations ?? []);
        })
        .catch(() => {
          if (!cancelled) setRows([]);
        });

    void load();
    const timer = setInterval(load, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [handle]);

  return (
    <div className="panel">
      <h2>Riwayat donasi</h2>
      {rows === null && <div className="empty">Memuat…</div>}
      {rows?.length === 0 && (
        <div className="empty">
          Belum ada donasi. Riwayat dibaca ulang dari chain setiap server dinyalakan, jadi tidak
          hilang saat restart.
        </div>
      )}
      {rows && rows.length > 0 && (
        <div className="scroll-x">
          <table>
            <thead>
              <tr>
                <th>Waktu</th>
                <th>Dari</th>
                <th>Jumlah</th>
                <th>Pesan</th>
                <th>Tx</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.key}>
                  <td className="note mono">
                    {new Date(d.timestamp * 1000).toLocaleString("id-ID", {
                      day: "2-digit",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </td>
                  <td>{d.name}</td>
                  <td className="mono">
                    {d.amountFormatted} {d.symbol}
                  </td>
                  <td>{d.message}</td>
                  <td>
                    {d.txHash !== "0x" ? (
                      <a href={`${explorerUrl}/tx/${d.txHash}`} target="_blank" rel="noreferrer">
                        ↗
                      </a>
                    ) : (
                      <span className="pill">test</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
