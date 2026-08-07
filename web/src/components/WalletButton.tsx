"use client";

import { useState, useSyncExternalStore } from "react";
import { useAccount, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import type { Connector } from "wagmi";
import { activeChain } from "@/lib/config";

type Eip1193 = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> };

/** MetaMask's code for "user clicked reject". */
const USER_REJECTED = 4001;

function errorCode(err: unknown): number | undefined {
  return typeof err === "object" && err !== null ? (err as { code?: number }).code : undefined;
}

/**
 * Ask the wallet to re-confirm which accounts this site may see.
 *
 * wagmi's connect() ends up at `eth_requestAccounts`, which resolves *silently*
 * once a site has been authorised — so pressing "Connect" a second time appears
 * to do nothing at all. `wallet_requestPermissions` (EIP-2255) always opens the
 * account picker, which is the confirmation people expect to see.
 *
 * Returns false only when the user rejected the prompt. Wallets that don't
 * implement the method fall through to the normal connect path.
 */
async function requestAccountPermission(connector: Connector): Promise<boolean> {
  let provider: unknown;
  try {
    provider = await connector.getProvider();
  } catch {
    return true;
  }

  const request = (provider as Eip1193 | undefined)?.request;
  if (typeof request !== "function") return true;

  try {
    await (provider as Eip1193).request({
      method: "wallet_requestPermissions",
      params: [{ eth_accounts: {} }],
    });
    return true;
  } catch (err) {
    if (errorCode(err) === USER_REJECTED) return false;
    // -32601 / -32602: wallet doesn't support EIP-2255. Let connect() handle it.
    return true;
  }
}

/**
 * Hand the permission back so the next connect prompts again.
 *
 * Without this, "Disconnect" only clears wagmi's local state: the site keeps its
 * MetaMask authorisation, so reconnecting never asks anything. MetaMask-only —
 * other wallets simply keep the local disconnect.
 */
async function revokeAccountPermission(connector: Connector | undefined): Promise<boolean> {
  if (!connector) return false;
  try {
    const provider = (await connector.getProvider()) as Eip1193 | undefined;
    await provider?.request({
      method: "wallet_revokePermissions",
      params: [{ eth_accounts: {} }],
    });
    return true;
  } catch {
    // -32601 on MetaMask builds without revocation support. The local
    // disconnect still happened; the site just keeps its authorisation.
    return false;
  }
}

/**
 * Both of these read browser-only state that the server cannot know.
 *
 * `useSyncExternalStore` is the right tool rather than `useState` + `useEffect`:
 * it gives React an explicit server snapshot to render during SSR and a client
 * snapshot to hydrate with, without a setState-in-effect round trip.
 */

/** False during SSR, true once hydrated — the classic wallet-UI mount guard. */
const mountedStore = {
  subscribe: () => () => {},
  getSnapshot: () => true,
  getServerSnapshot: () => false,
};

/**
 * Whether a wallet extension is actually installed.
 *
 * This cannot be inferred from wagmi's connector list: `injected()` is always
 * registered whether or not a wallet exists, so checking the list would always
 * say "installed" and the real failure would surface as a raw
 * ConnectorNotFoundError. `window.ethereum` is the honest signal.
 */
const walletStore = {
  subscribe: (onChange: () => void) => {
    // Extensions announce themselves asynchronously (EIP-6963); one that injects
    // late would otherwise be reported as missing forever.
    window.addEventListener("eip6963:announceProvider", onChange);
    const retry = setTimeout(onChange, 800);
    return () => {
      window.removeEventListener("eip6963:announceProvider", onChange);
      clearTimeout(retry);
    };
  },
  getSnapshot: () => Boolean((window as { ethereum?: unknown }).ethereum),
  // Assume present on the server so the "install a wallet" banner never flashes
  // before hydration has had a chance to look.
  getServerSnapshot: () => true,
};

/**
 * Connect / disconnect, plus a wrong-network guard.
 *
 * Rendered only after mount: wagmi's `ssr: true` means the server has no idea
 * which wallet the user has, so painting a connected state during SSR would
 * hydrate into a mismatch.
 */
export function WalletButton() {
  const mounted = useSyncExternalStore(
    mountedStore.subscribe,
    mountedStore.getSnapshot,
    mountedStore.getServerSnapshot,
  );
  const hasWallet = useSyncExternalStore(
    walletStore.subscribe,
    walletStore.getSnapshot,
    walletStore.getServerSnapshot,
  );

  /**
   * `chainId` MUST come from the account, not from `useChainId()`.
   *
   * `useChainId()` returns `config.state.chainId` — the chain wagmi's config is
   * pointed at. This config lists only Monad, so that hook can never return
   * anything else, and the wrong-network guard below would never fire even with
   * the wallet sitting on a completely different chain. `useAccount().chainId`
   * comes from the live connector and reports the wallet's real chain.
   */
  const { address, isConnected, chainId, connector: activeConnector } = useAccount();
  const { connect, connectors, isPending, error } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain, isPending: switching } = useSwitchChain();
  const [asking, setAsking] = useState(false);
  /** Null until a disconnect has been attempted; false when the wallet refused. */
  const [revoked, setRevoked] = useState<boolean | null>(null);

  async function handleConnect(connector: Connector) {
    setAsking(true);
    try {
      const approved = await requestAccountPermission(connector);
      if (!approved) return; // user closed the MetaMask prompt
      connect({ connector });
    } finally {
      setAsking(false);
    }
  }

  async function handleDisconnect() {
    disconnect();
    setRevoked(await revokeAccountPermission(activeConnector));
  }

  if (!mounted) {
    return (
      <button className="secondary" disabled>
        Memuat…
      </button>
    );
  }

  if (!isConnected) {
    const injectedConnector = connectors.find((c) => c.id === "injected") ?? connectors[0];

    if (!hasWallet) {
      return (
        <div>
          <div className="banner" style={{ marginBottom: 12 }}>
            Belum ada wallet extension di browser ini. Install{" "}
            <a href="https://metamask.io/download/" target="_blank" rel="noreferrer">
              MetaMask
            </a>{" "}
            atau{" "}
            <a href="https://rabby.io/" target="_blank" rel="noreferrer">
              Rabby
            </a>
            , lalu muat ulang halaman.
          </div>
          <button className="secondary" onClick={() => window.location.reload()}>
            Muat ulang
          </button>
        </div>
      );
    }

    return (
      <div>
        <button
          onClick={() => injectedConnector && void handleConnect(injectedConnector)}
          disabled={isPending || asking}
        >
          {asking ? "Cek wallet kamu…" : isPending ? "Menghubungkan…" : "Hubungkan Wallet"}
        </button>
        {/*
          Once a site holds MetaMask's eth_accounts permission, both
          eth_requestAccounts and wallet_requestPermissions resolve without
          asking anything — so this button connects instantly and looks like it
          did nothing. Say so, rather than let it read as broken.
        */}
        {revoked === false && (
          <p className="note" style={{ marginTop: 10 }}>
            Situs ini masih diizinkan di MetaMask, jadi menghubungkan lagi tidak akan
            memunculkan konfirmasi. Kalau mau lihat popup-nya: buka MetaMask →{" "}
            <strong>Connected sites</strong> → hapus <code>localhost:3000</code>.
          </p>
        )}
        {error && <div className="error">{error.message}</div>}
      </div>
    );
  }

  // `chainId` is undefined for a heartbeat right after connecting; don't flash a
  // scary banner before the connector has reported where it actually is.
  const wrongNetwork = chainId !== undefined && chainId !== activeChain.id;

  return (
    <div>
      <div className="btn-row">
        <span className="mono" title={address}>
          {address?.slice(0, 6)}…{address?.slice(-4)}
        </span>
        <span className={`pill ${wrongNetwork ? "pill-live" : ""}`}>
          {chainId === undefined
            ? "Mendeteksi chain…"
            : wrongNetwork
              ? `Chain ${chainId}`
              : activeChain.name}
        </span>
        <button className="secondary small" onClick={() => void handleDisconnect()}>
          Putuskan
        </button>
      </div>

      {wrongNetwork && (
        <div className="banner banner-live" style={{ marginTop: 14, marginBottom: 0 }}>
          Wallet sedang di chain {chainId}. Streamo jalan di {activeChain.name} ({activeChain.id}).
          <div style={{ marginTop: 10 }}>
            <button onClick={() => switchChain({ chainId: activeChain.id })} disabled={switching}>
              {switching ? "Memindahkan…" : `Pindah ke ${activeChain.name}`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
