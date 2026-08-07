"use client";

import { useEffect, useMemo, useState } from "react";
import {
  useAccount,
  useBalance,
  useConfig,
  useReadContract,
  useWaitForTransactionReceipt,
  useWriteContract,
} from "wagmi";
import { readContract } from "wagmi/actions";
import { formatUnits, parseUnits, type Address, type Hex } from "viem";
import { streamoDonationsAbi, mockErc20Abi } from "@/lib/abi";
import { donationsAddress, tokens, activeChain, explorerUrl, gasCeilings } from "@/lib/config";
import { estimateGasLimit, humanizeRevert } from "@/lib/gas";
import { WalletButton } from "@/components/WalletButton";
import type { DonationAlert } from "@/lib/types";

const MAX_NAME = 32;
const MAX_MESSAGE = 280;
const QUICK_AMOUNTS = ["0.05", "0.1", "0.5", "1"];

type Status =
  | { kind: "idle" }
  | { kind: "working"; label: string }
  | { kind: "error"; message: string }
  | { kind: "done"; txHash: Hex };

export default function DonateClient({ handle }: { handle: string }) {
  const config = useConfig();
  // chainId from the account, not useChainId(): the latter reports the config's
  // chain (always Monad here) and would let a donor submit while their wallet
  // sits on another network. See the note in WalletButton.
  const { address: account, isConnected, chainId } = useAccount();
  const { writeContractAsync } = useWriteContract();

  const [symbol, setSymbol] = useState(tokens[0].symbol);
  const [amount, setAmount] = useState("0.1");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const token = useMemo(() => tokens.find((t) => t.symbol === symbol) ?? tokens[0], [symbol]);

  // Resolve the handle to the streamer's payout address. Everything downstream
  // uses the address, which keeps the donation on the cheaper code path.
  const {
    data: streamer,
    isLoading: resolving,
    error: resolveError,
  } = useReadContract({
    abi: streamoDonationsAbi,
    address: donationsAddress ?? undefined,
    functionName: "resolve",
    args: [handle],
    query: { enabled: Boolean(donationsAddress) },
  });

  const streamerAddress = streamer as Address | undefined;
  const isRegistered =
    streamerAddress && streamerAddress !== "0x0000000000000000000000000000000000000000";

  const receipt = useWaitForTransactionReceipt({
    hash: status.kind === "done" ? status.txHash : undefined,
  });

  // Tell the server as soon as the donation is mined so the overlay fires now
  // rather than on the watcher's next poll. Purely a latency win — the poller
  // remains the source of truth, so a failure here is not worth surfacing.
  useEffect(() => {
    if (status.kind !== "done" || receipt.data?.status !== "success") return;
    void fetch("/api/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ txHash: status.txHash }),
    }).catch(() => {});
  }, [status, receipt.data?.status]);

  async function donate() {
    if (!donationsAddress || !account || !streamerAddress || !isRegistered) return;

    let parsedAmount: bigint;
    try {
      parsedAmount = parseUnits(amount, token.decimals);
    } catch {
      setStatus({ kind: "error", message: `Jumlah tidak valid: ${amount}` });
      return;
    }
    if (parsedAmount <= 0n) {
      setStatus({ kind: "error", message: "Jumlah donasi harus lebih dari nol." });
      return;
    }
    if (new TextEncoder().encode(name).length > MAX_NAME) {
      setStatus({ kind: "error", message: `Nama maksimal ${MAX_NAME} byte.` });
      return;
    }
    if (new TextEncoder().encode(message).length > MAX_MESSAGE) {
      setStatus({ kind: "error", message: `Pesan maksimal ${MAX_MESSAGE} byte.` });
      return;
    }

    try {
      if (token.address === null) {
        setStatus({ kind: "working", label: "Menghitung gas…" });
        const gas = await estimateGasLimit({
          config,
          account,
          address: donationsAddress,
          abi: streamoDonationsAbi as never,
          functionName: "donate",
          args: [streamerAddress, name, message],
          value: parsedAmount,
          ceiling: gasCeilings.donateNative,
        });

        setStatus({ kind: "working", label: "Konfirmasi di wallet…" });
        const txHash = await writeContractAsync({
          abi: streamoDonationsAbi,
          address: donationsAddress,
          functionName: "donate",
          args: [streamerAddress, name, message],
          value: parsedAmount,
          gas,
        });
        setStatus({ kind: "done", txHash });
        return;
      }

      // ERC-20: top up the allowance first if it is short.
      const allowance = (await readContract(config, {
        abi: mockErc20Abi,
        address: token.address,
        functionName: "allowance",
        args: [account, donationsAddress],
      })) as bigint;

      if (allowance < parsedAmount) {
        setStatus({ kind: "working", label: `Approve ${token.symbol}…` });
        const approveGas = await estimateGasLimit({
          config,
          account,
          address: token.address,
          abi: mockErc20Abi as never,
          functionName: "approve",
          args: [donationsAddress, parsedAmount],
          ceiling: gasCeilings.approve,
        });
        const approveHash = await writeContractAsync({
          abi: mockErc20Abi,
          address: token.address,
          functionName: "approve",
          args: [donationsAddress, parsedAmount],
          gas: approveGas,
        });

        setStatus({ kind: "working", label: "Menunggu approve masuk block…" });
        const { waitForTransactionReceipt } = await import("viem/actions");
        // The donation's gas estimate below runs against post-approve state, so
        // it must not start until the approval is actually mined.
        await waitForTransactionReceipt(config.getClient({ chainId: activeChain.id }) as never, {
          hash: approveHash,
        });
      }

      setStatus({ kind: "working", label: "Menghitung gas…" });
      const gas = await estimateGasLimit({
        config,
        account,
        address: donationsAddress,
        abi: streamoDonationsAbi as never,
        functionName: "donateERC20",
        args: [streamerAddress, token.address, parsedAmount, name, message],
        ceiling: gasCeilings.donateErc20,
      });

      setStatus({ kind: "working", label: "Konfirmasi di wallet…" });
      const txHash = await writeContractAsync({
        abi: streamoDonationsAbi,
        address: donationsAddress,
        functionName: "donateERC20",
        args: [streamerAddress, token.address, parsedAmount, name, message],
        gas,
      });
      setStatus({ kind: "done", txHash });
    } catch (err) {
      setStatus({ kind: "error", message: humanizeRevert(err) });
    }
  }

  const wrongNetwork = isConnected && chainId !== undefined && chainId !== activeChain.id;
  const busy = status.kind === "working";

  return (
    <>
      <div className="panel">
        <h2>Wallet</h2>
        <WalletButton />
      </div>

      {!donationsAddress ? (
        <div className="banner">
          Kontrak belum dikonfigurasi. Isi <code>NEXT_PUBLIC_DONATIONS_ADDRESS</code> di{" "}
          <code>web/.env.local</code>, lalu restart server.
        </div>
      ) : (
        <div className="panel">
          <h2>Kirim donasi</h2>

          {resolving && <p className="note">Mencari @{handle} di kontrak…</p>}
          {resolveError && <div className="error">{humanizeRevert(resolveError)}</div>}

          {!resolving && !resolveError && !isRegistered && (
            <div className="empty">
              Handle <code>{handle}</code> belum terdaftar. Streamer perlu mendaftar dulu lewat{" "}
              <a href="/dashboard">Dashboard</a>.
            </div>
          )}

          {isRegistered && (
            <>
              <p className="note" style={{ marginTop: -6 }}>
                Dana langsung masuk ke{" "}
                <a
                  className="mono"
                  href={`${explorerUrl}/address/${streamerAddress}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {streamerAddress?.slice(0, 10)}…{streamerAddress?.slice(-8)} ↗
                </a>{" "}
                di transaksi yang sama.
              </p>

              <div className="row" style={{ marginTop: 16 }}>
                <div className="field">
                  <label htmlFor="token">Token</label>
                  <select
                    id="token"
                    value={symbol}
                    onChange={(e) => setSymbol(e.target.value)}
                    disabled={busy}
                  >
                    {tokens.map((t) => (
                      <option key={t.symbol} value={t.symbol}>
                        {t.symbol}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="amount">Jumlah</label>
                  <input
                    id="amount"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    inputMode="decimal"
                    disabled={busy}
                  />
                </div>
              </div>

              <div className="btn-row" style={{ marginTop: -4, marginBottom: 16 }}>
                {QUICK_AMOUNTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    className="secondary small"
                    disabled={busy}
                    onClick={() => setAmount(q)}
                  >
                    {q}
                  </button>
                ))}
                <Balance token={token} />
              </div>

              <div className="field">
                <label htmlFor="name">Nama kamu · maks {MAX_NAME} byte</label>
                <input
                  id="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Anonymous"
                  maxLength={MAX_NAME}
                  disabled={busy}
                />
              </div>

              <div className="field">
                <label htmlFor="message">
                  Pesan — dibacakan di stream · {message.length}/{MAX_MESSAGE}
                </label>
                <textarea
                  id="message"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  maxLength={MAX_MESSAGE}
                  placeholder="Semangat terus streamnya!"
                  disabled={busy}
                />
              </div>

              <button onClick={donate} disabled={!isConnected || wrongNetwork || busy}>
                {busy
                  ? (status as { label: string }).label
                  : `Donasi ${amount || "0"} ${token.symbol}`}
              </button>

              {!isConnected && (
                <p className="note" style={{ marginTop: 12 }}>
                  Hubungkan wallet dulu di panel di atas.
                </p>
              )}

              {wrongNetwork && (
                <p className="note" style={{ marginTop: 12 }}>
                  Wallet kamu di chain {chainId}. Pindah ke {activeChain.name} di panel Wallet
                  sebelum donasi.
                </p>
              )}

              {status.kind === "error" && <div className="error">{status.message}</div>}

              {status.kind === "done" && (
                <div className="ok">
                  {receipt.isLoading && "Transaksi terkirim, menunggu konfirmasi…"}
                  {receipt.data?.status === "success" &&
                    "Donasi terkirim. Alert sudah muncul di stream."}
                  {receipt.data?.status === "reverted" && "Transaksi ter-revert di chain."}
                  <div style={{ marginTop: 6 }}>
                    <a
                      className="mono"
                      href={`${explorerUrl}/tx/${status.txHash}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {status.txHash.slice(0, 20)}… ↗
                    </a>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {isRegistered && token.address !== null && (
        <TokenFaucet token={token.address} symbol={token.symbol} decimals={token.decimals} />
      )}

      {isRegistered && <RecentDonations handle={handle} />}
    </>
  );
}

/** Current balance for the selected token, so donors don't guess. */
function Balance({ token }: { token: (typeof tokens)[number] }) {
  const { address, isConnected } = useAccount();

  const native = useBalance({
    address,
    query: { enabled: isConnected && token.address === null },
  });

  const erc20 = useReadContract({
    abi: mockErc20Abi,
    address: token.address ?? undefined,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: isConnected && token.address !== null },
  });

  if (!isConnected) return null;

  const raw =
    token.address === null
      ? native.data?.value
      : (erc20.data as bigint | undefined);

  if (raw === undefined) return null;

  return (
    <span className="note mono" style={{ alignSelf: "center" }}>
      saldo {formatUnits(raw, token.decimals).replace(/(\.\d{4})\d+$/, "$1")} {token.symbol}
    </span>
  );
}

/** Testnet convenience: MockERC20 lets anyone mint, so donors can self-serve. */
function TokenFaucet({
  token,
  symbol,
  decimals,
}: {
  token: Address;
  symbol: string;
  decimals: number;
}) {
  const { address: account, isConnected } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const [state, setState] = useState<string | null>(null);

  const { data: balance, refetch } = useReadContract({
    abi: mockErc20Abi,
    address: token,
    functionName: "balanceOf",
    args: account ? [account] : undefined,
    query: { enabled: Boolean(account) },
  });

  return (
    <div className="panel panel-tight">
      <h2>Faucet {symbol}</h2>
      <div className="btn-row">
        <button
          className="secondary"
          disabled={!isConnected}
          onClick={async () => {
            try {
              setState("Minting…");
              await writeContractAsync({
                abi: mockErc20Abi,
                address: token,
                functionName: "faucet",
                args: [],
              });
              setState("Berhasil. Saldo menyusul beberapa detik lagi.");
              setTimeout(() => void refetch(), 2500);
            } catch (err) {
              setState(humanizeRevert(err));
            }
          }}
        >
          Ambil {symbol} gratis
        </button>
        <span className="note mono" style={{ alignSelf: "center" }}>
          saldo{" "}
          {balance !== undefined ? formatUnits(balance as bigint, decimals) : "—"} {symbol}
        </span>
      </div>
      {state && (
        <p className="note" style={{ marginTop: 12 }}>
          {state}
        </p>
      )}
    </div>
  );
}

/** Real on-chain activity for this streamer, so the page isn't a dead form. */
function RecentDonations({ handle }: { handle: string }) {
  const [rows, setRows] = useState<DonationAlert[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch(`/api/donations/${handle}?limit=8`)
        .then((r) => r.json())
        .then((d: { donations?: DonationAlert[] }) => {
          if (!cancelled) setRows((d.donations ?? []).filter((x) => x.txHash !== "0x"));
        })
        .catch(() => {
          if (!cancelled) setRows([]);
        });

    void load();
    const timer = setInterval(load, 6000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [handle]);

  if (!rows || rows.length === 0) return null;

  return (
    <div className="panel">
      <h2>Donasi terbaru</h2>
      <div className="scroll-x">
        <table>
          <tbody>
            {rows.map((d) => (
              <tr key={d.key}>
                <td style={{ width: "1%", whiteSpace: "nowrap" }}>
                  <strong>{d.name}</strong>
                </td>
                <td className="mono" style={{ width: "1%", whiteSpace: "nowrap" }}>
                  {d.amountFormatted} {d.symbol}
                </td>
                <td className="note">{d.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
