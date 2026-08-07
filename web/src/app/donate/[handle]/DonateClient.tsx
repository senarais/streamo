"use client";

import { useEffect, useMemo, useState } from "react";
import {
  useAccount,
  useChainId,
  useConfig,
  useReadContract,
  useWaitForTransactionReceipt,
  useWriteContract,
} from "wagmi";
import { readContract } from "wagmi/actions";
import { parseUnits, formatUnits, type Address, type Hex } from "viem";
import { streamoDonationsAbi, mockErc20Abi } from "@/lib/abi";
import { donationsAddress, tokens, activeChain, explorerUrl, gasCeilings } from "@/lib/config";
import { estimateGasLimit, humanizeRevert } from "@/lib/gas";
import { WalletButton } from "@/components/WalletButton";

const MAX_NAME = 32;
const MAX_MESSAGE = 280;

type Status =
  | { kind: "idle" }
  | { kind: "working"; label: string }
  | { kind: "error"; message: string }
  | { kind: "done"; txHash: Hex };

export default function DonateClient({ handle }: { handle: string }) {
  const config = useConfig();
  const { address: account, isConnected } = useAccount();
  const chainId = useChainId();
  const { writeContractAsync } = useWriteContract();

  const [symbol, setSymbol] = useState(tokens[0].symbol);
  const [amount, setAmount] = useState("0.1");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const token = useMemo(
    () => tokens.find((t) => t.symbol === symbol) ?? tokens[0],
    [symbol],
  );

  // Resolve the handle to the streamer's payout address. Everything downstream
  // uses the address, which keeps the donation itself on the cheap code path.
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
  // is still the source of truth, so a failure here is not worth surfacing.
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
        const publicClient = config.getClient({ chainId: activeChain.id });
        // The donation's gas estimate below runs against post-approve state, so
        // it must not start until the approval is actually mined.
        const { waitForTransactionReceipt } = await import("viem/actions");
        await waitForTransactionReceipt(publicClient as never, { hash: approveHash });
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

  if (!donationsAddress) {
    return (
      <div className="banner">
        Kontrak belum di-deploy. Set <code>NEXT_PUBLIC_DONATIONS_ADDRESS</code> di{" "}
        <code>web/.env.local</code>, lalu restart server.
      </div>
    );
  }

  const wrongNetwork = isConnected && chainId !== activeChain.id;
  const busy = status.kind === "working";

  return (
    <>
      <div className="panel">
        <h2>Wallet</h2>
        <WalletButton />
      </div>

      <div className="panel">
        <h2>Donasi ke @{handle}</h2>

        {resolving && <p className="note">Mencari streamer di kontrak…</p>}
        {resolveError && <div className="error">{humanizeRevert(resolveError)}</div>}
        {!resolving && !resolveError && !isRegistered && (
          <div className="banner" style={{ marginBottom: 0 }}>
            Handle <code>{handle}</code> belum terdaftar. Streamer harus register dulu di{" "}
            <a href="/dashboard">dashboard</a>.
          </div>
        )}

        {isRegistered && (
          <>
            <p className="note">
              Dana langsung masuk ke <code>{streamerAddress}</code> dalam transaksi yang sama —
              kontrak tidak pernah menahan dana.
            </p>

            <div className="row">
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

            <div className="field">
              <label htmlFor="name">Nama kamu ({MAX_NAME} byte max)</label>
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
                Pesan — dibacain TTS di stream ({message.length}/{MAX_MESSAGE})
              </label>
              <textarea
                id="message"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                maxLength={MAX_MESSAGE}
                placeholder="Semangat terus streamnya bang!"
                disabled={busy}
              />
            </div>

            <button onClick={donate} disabled={!isConnected || wrongNetwork || busy}>
              {busy
                ? (status as { label: string }).label
                : `Donasi ${amount || "0"} ${token.symbol}`}
            </button>

            {!isConnected && <div className="note" style={{ marginTop: 10 }}>Connect wallet dulu.</div>}

            {status.kind === "error" && <div className="error">{status.message}</div>}

            {status.kind === "done" && (
              <div className="ok">
                {receipt.isLoading && "Transaksi terkirim, menunggu konfirmasi…"}
                {receipt.data?.status === "success" && "Donasi terkirim! Alert harusnya udah muncul di OBS."}
                {receipt.data?.status === "reverted" && "Transaksi ter-revert di chain."}
                <div style={{ marginTop: 6 }}>
                  <a
                    href={`${explorerUrl}/tx/${status.txHash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="mono"
                  >
                    {status.txHash.slice(0, 18)}… ↗
                  </a>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {isRegistered && token.address !== null && (
        <TokenFaucet token={token.address} symbol={token.symbol} decimals={token.decimals} />
      )}
    </>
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
    <div className="panel">
      <h2>Faucet {symbol}</h2>
      <p className="note">
        Saldo kamu:{" "}
        <code>
          {balance !== undefined ? formatUnits(balance as bigint, decimals) : "—"} {symbol}
        </code>
      </p>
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
            setState("Minted. Refresh saldo sebentar lagi.");
            setTimeout(() => void refetch(), 2000);
          } catch (err) {
            setState(humanizeRevert(err));
          }
        }}
      >
        Ambil {symbol} gratis
      </button>
      {state && <div className="note" style={{ marginTop: 10 }}>{state}</div>}
    </div>
  );
}
