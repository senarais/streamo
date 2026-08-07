"use client";

import { useState, useSyncExternalStore } from "react";
import { useAccount, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import type { Connector } from "wagmi";
import { activeChain } from "@/lib/config";

type Eip1193 = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> };

/** False during SSR, true once hydrated — the wallet UI can't render on the server. */
const mountedStore = {
  subscribe: () => () => {},
  getSnapshot: () => true,
  getServerSnapshot: () => false,
};

/**
 * Pick the connectors worth showing.
 *
 * wagmi discovers every installed wallet through EIP-6963 (`mipd`) and exposes
 * one connector per wallet, keyed by its rdns — `io.metamask`, `app.phantom`.
 * The generic `injected()` connector is different: it grabs whatever is sitting
 * on `window.ethereum`.
 *
 * That distinction matters. When two wallets are installed they fight over
 * `window.ethereum`, and the winner is often a compatibility shim that reports
 * `isMetaMask: true` while quietly dropping requests — `wallet_switchEthereumChain`
 * resolves successfully and the chain never changes. Connecting through the
 * EIP-6963 connector talks to the real extension instead, so switching chains,
 * account prompts and signing all behave.
 *
 * So: prefer discovered wallets, and fall back to the generic connector only
 * when nothing announced itself.
 */
function usableConnectors(connectors: readonly Connector[]): Connector[] {
  const discovered = connectors.filter((c) => c.id !== "injected");
  return discovered.length > 0 ? discovered : [...connectors];
}

/**
 * Hand the account permission back so the next connect prompts again.
 *
 * Without this, disconnecting only clears wagmi's local state: the site keeps
 * its authorisation, so reconnecting never asks anything. Not every wallet
 * implements revocation — MetaMask added it in 11.x and older builds answer
 * -32601, in which case the local disconnect is all we get.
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
    return false;
  }
}

export function WalletButton() {
  const mounted = useSyncExternalStore(
    mountedStore.subscribe,
    mountedStore.getSnapshot,
    mountedStore.getServerSnapshot,
  );

  /**
   * `chainId` MUST come from the account, not from `useChainId()`.
   *
   * `useChainId()` returns `config.state.chainId` — the chain wagmi's config is
   * pointed at. This config lists only Monad, so that hook can never return
   * anything else, and the wrong-network guard below would never fire even with
   * the wallet sitting on a completely different chain.
   */
  const { address, isConnected, chainId, connector: activeConnector } = useAccount();
  const { connect, connectors, isPending, variables, error } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain, isPending: switching, error: switchError } = useSwitchChain();
  const [revoked, setRevoked] = useState<boolean | null>(null);

  if (!mounted) {
    return (
      <button className="secondary" disabled>
        Memuat…
      </button>
    );
  }

  if (!isConnected) {
    const options = usableConnectors(connectors);

    if (options.length === 0) {
      return (
        <div className="banner" style={{ marginBottom: 0 }}>
          Tidak ada wallet terdeteksi di browser ini. Install{" "}
          <a href="https://metamask.io/download/" target="_blank" rel="noreferrer">
            MetaMask
          </a>{" "}
          atau{" "}
          <a href="https://rabby.io/" target="_blank" rel="noreferrer">
            Rabby
          </a>
          , lalu muat ulang halaman.
        </div>
      );
    }

    return (
      <div>
        <div className="btn-row">
          {options.map((c) => {
            const busy = isPending && variables?.connector === c;
            return (
              <button key={c.uid} onClick={() => connect({ connector: c })} disabled={isPending}>
                {c.icon && (
                  // EIP-6963 icons are data URIs, so no external request here.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={c.icon}
                    alt=""
                    width={16}
                    height={16}
                    style={{ verticalAlign: "-3px", marginRight: 8, borderRadius: 4 }}
                  />
                )}
                {busy ? "Membuka wallet…" : c.name}
              </button>
            );
          })}
        </div>

        {options.length > 1 && (
          <p className="note" style={{ marginTop: 10 }}>
            Terdeteksi {options.length} wallet. Pilih yang mau dipakai — Streamo langsung
            bicara ke ekstensi itu, bukan ke <code>window.ethereum</code> yang bisa direbut
            wallet lain.
          </p>
        )}

        {revoked === false && (
          <p className="note" style={{ marginTop: 10 }}>
            Wallet ini tidak mendukung pencabutan izin dari halaman web, jadi menghubungkan
            lagi bisa langsung tersambung tanpa konfirmasi. Untuk memaksa popup: buka wallet
            → <strong>Connected sites</strong> → hapus <code>localhost:3000</code>.
          </p>
        )}

        {error && <div className="error">{error.message}</div>}
      </div>
    );
  }

  // `chainId` is briefly undefined right after connecting; don't flash a banner
  // before the connector has reported where it actually is.
  const wrongNetwork = chainId !== undefined && chainId !== activeChain.id;

  return (
    <div>
      <div className="btn-row">
        {activeConnector?.icon && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={activeConnector.icon}
            alt=""
            width={18}
            height={18}
            style={{ borderRadius: 4 }}
          />
        )}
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
        <button
          className="secondary small"
          onClick={async () => {
            disconnect();
            setRevoked(await revokeAccountPermission(activeConnector));
          }}
        >
          Putuskan
        </button>
      </div>

      {wrongNetwork && (
        <div className="banner banner-live" style={{ marginTop: 14, marginBottom: 0 }}>
          Wallet sedang di chain {chainId}. Streamo jalan di {activeChain.name} ({activeChain.id}
          ).
          <div style={{ marginTop: 10 }}>
            <button onClick={() => switchChain({ chainId: activeChain.id })} disabled={switching}>
              {switching ? "Memindahkan…" : `Pindah ke ${activeChain.name}`}
            </button>
          </div>
          {switchError && <div className="error">{switchError.message}</div>}
        </div>
      )}
    </div>
  );
}
