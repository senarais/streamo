"use client";

import { useSyncExternalStore } from "react";
import { useAccount, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { activeChain } from "@/lib/config";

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
  const { address, isConnected, chainId } = useAccount();
  const { connect, connectors, isPending, error } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain, isPending: switching } = useSwitchChain();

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
          onClick={() => injectedConnector && connect({ connector: injectedConnector })}
          disabled={isPending}
        >
          {isPending ? "Menghubungkan…" : "Hubungkan Wallet"}
        </button>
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
        <button className="secondary small" onClick={() => disconnect()}>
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
