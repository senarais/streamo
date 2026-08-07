"use client";

import { useCallback, useEffect, useState } from "react";
import { useAccount, useChainId, useConfig, useReadContract, useWriteContract } from "wagmi";
import { streamoDonationsAbi } from "@/lib/abi";
import { donationsAddress, activeChain, explorerUrl, gasCeilings, tokens } from "@/lib/config";
import { estimateGasLimit, humanizeRevert } from "@/lib/gas";
import { WalletButton } from "@/components/WalletButton";
import type { DonationAlert, StreamerSettings } from "@/lib/types";
import { defaultSettings } from "@/lib/types";

export default function DashboardClient() {
  const config = useConfig();
  const { address: account, isConnected } = useAccount();
  const chainId = useChainId();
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
      setRegisterState("Handle harus 3–24 karakter, hanya huruf/angka/underscore.");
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

      setRegisterState("Menunggu konfirmasi…");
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

  if (!donationsAddress) {
    return (
      <div className="banner">
        Kontrak belum di-deploy. Deploy dulu, lalu isi <code>NEXT_PUBLIC_DONATIONS_ADDRESS</code> di{" "}
        <code>web/.env.local</code> dan restart <code>npm run dev</code>.
        <br />
        <br />
        Tombol <strong>Test Alert</strong> di bawah tetap jalan tanpa kontrak — cukup buat nyetel
        posisi dan volume di OBS.
        <OverlayTools handle="demo" />
      </div>
    );
  }

  return (
    <>
      <div className="panel">
        <h2>Wallet</h2>
        <WalletButton />
      </div>

      <div className="panel">
        <h2>Handle</h2>
        {!isConnected && <p className="note">Connect wallet dulu buat daftar handle.</p>}

        {isConnected && hasHandle && (
          <p>
            Wallet ini terdaftar sebagai <code>@{handle}</code>.{" "}
            <a href={`/donate/${handle}`} target="_blank" rel="noreferrer">
              Buka halaman donasi ↗
            </a>
          </p>
        )}

        {isConnected && !hasHandle && (
          <>
            <div className="field">
              <label htmlFor="handle">Pilih handle (a–z, 0–9, underscore)</label>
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
          </>
        )}

        {registerState && <div className="note" style={{ marginTop: 10 }}>{registerState}</div>}
      </div>

      {hasHandle && <OverlayTools handle={handle} />}
      {hasHandle && <SettingsPanel handle={handle} />}
      {hasHandle && <History handle={handle} />}
    </>
  );
}

/** The bit a streamer actually copies into OBS, plus a no-cost preview. */
function OverlayTools({ handle }: { handle: string }) {
  const [origin, setOrigin] = useState("");
  const [testState, setTestState] = useState<string | null>(null);
  const [testAmount, setTestAmount] = useState("1");
  const [testSymbol, setTestSymbol] = useState(tokens[0].symbol);
  const [copied, setCopied] = useState(false);

  // window is unavailable during SSR; the URL is only meaningful in the browser.
  useEffect(() => setOrigin(window.location.origin), []);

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
          message: "Ini alert percobaan dari Streamo. Kalau kedengeran, TTS-nya udah jalan!",
        }),
      });
      const data = (await res.json()) as { delivered?: number; error?: string };
      if (!res.ok) {
        setTestState(data.error ?? "Gagal kirim test alert.");
        return;
      }
      setTestState(
        data.delivered
          ? `Terkirim ke ${data.delivered} overlay yang lagi konek.`
          : "Terkirim, tapi belum ada overlay yang konek. Buka URL overlay di OBS atau tab baru dulu.",
      );
    } catch (err) {
      setTestState(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="panel">
      <h2>Overlay OBS</h2>
      <p className="note">
        Di OBS: <strong>Sources → + → Browser</strong>, tempel URL ini, set{" "}
        <strong>1920×1080</strong>, centang <strong>Control audio via OBS</strong>, dan{" "}
        <strong>matikan</strong> &ldquo;Shutdown source when not visible&rdquo;.
      </p>

      <div className="field">
        <input readOnly value={overlayUrl} className="mono" onFocus={(e) => e.target.select()} />
      </div>
      <button
        className="secondary"
        disabled={!overlayUrl}
        onClick={async () => {
          await navigator.clipboard.writeText(overlayUrl);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? "Tersalin!" : "Salin URL overlay"}
      </button>

      <hr style={{ border: 0, borderTop: "1px solid var(--border)", margin: "20px 0" }} />

      <h2>Test alert</h2>
      <p className="note">Tanpa transaksi on-chain — buat nyetel posisi, volume, dan cek TTS.</p>
      <div className="row">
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
      {testState && <div className="note" style={{ marginTop: 10 }}>{testState}</div>}
    </div>
  );
}

function SettingsPanel({ handle }: { handle: string }) {
  const [settings, setSettings] = useState<StreamerSettings>(defaultSettings);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void fetch(`/api/settings/${handle}`)
      .then((r) => r.json())
      .then((d: { settings?: StreamerSettings }) => d.settings && setSettings(d.settings))
      .catch(() => {});
  }, [handle]);

  const save = useCallback(
    async (patch: Partial<StreamerSettings>) => {
      const next = { ...settings, ...patch };
      setSettings(next);
      await fetch(`/api/settings/${handle}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 1200);
    },
    [handle, settings],
  );

  return (
    <div className="panel">
      <h2>Pengaturan alert {saved && <span className="ok">tersimpan</span>}</h2>
      <p className="note">
        Berlaku untuk overlay yang konek berikutnya. Refresh Browser Source di OBS setelah ganti.
      </p>

      <div className="row">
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
          <label htmlFor="volume">Volume ({Math.round(settings.volume * 100)}%)</label>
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

      <div className="row">
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input
            type="checkbox"
            style={{ width: "auto" }}
            checked={settings.ttsEnabled}
            onChange={(e) => void save({ ttsEnabled: e.target.checked })}
          />
          Bacain pesan (TTS)
        </label>
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input
            type="checkbox"
            style={{ width: "auto" }}
            checked={settings.soundEnabled}
            onChange={(e) => void save({ soundEnabled: e.target.checked })}
          />
          Bunyi chime
        </label>
      </div>
    </div>
  );
}

function History({ handle }: { handle: string }) {
  const [rows, setRows] = useState<DonationAlert[]>([]);

  useEffect(() => {
    const load = () =>
      fetch(`/api/donations/${handle}`)
        .then((r) => r.json())
        .then((d: { donations?: DonationAlert[] }) => setRows(d.donations ?? []))
        .catch(() => {});

    void load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [handle]);

  return (
    <div className="panel">
      <h2>Donasi terakhir</h2>
      {rows.length === 0 && <p className="note">Belum ada donasi yang tercatat.</p>}
      {rows.length > 0 && (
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
                <td className="note">{new Date(d.timestamp * 1000).toLocaleTimeString()}</td>
                <td>{d.name}</td>
                <td>
                  {d.amountFormatted} {d.symbol}
                </td>
                <td>{d.message}</td>
                <td>
                  {d.txHash !== "0x" ? (
                    <a href={`${explorerUrl}/tx/${d.txHash}`} target="_blank" rel="noreferrer">
                      ↗
                    </a>
                  ) : (
                    <span className="note">test</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
