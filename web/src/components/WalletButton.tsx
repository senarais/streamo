"use client";

import { useEffect, useState } from "react";
import { useAccount, useConnect, useDisconnect, useChainId, useSwitchChain } from "wagmi";
import { activeChain } from "@/lib/config";

/**
 * Connect / disconnect + a wrong-network guard.
 *
 * Rendered only after mount: wagmi's `ssr: true` means the server has no idea
 * which wallet the user has, so painting a connected state during SSR would
 * hydrate into a mismatch.
 */
export function WalletButton() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const { address, isConnected } = useAccount();
  const { connect, connectors, isPending, error } = useConnect();
  const { disconnect } = useDisconnect();
  const chainId = useChainId();
  const { switchChain } = useSwitchChain();

  if (!mounted) {
    return (
      <button className="secondary" disabled>
        …
      </button>
    );
  }

  if (!isConnected) {
    const injectedConnector = connectors.find((c) => c.id === "injected") ?? connectors[0];
    return (
      <div>
        <button
          onClick={() => injectedConnector && connect({ connector: injectedConnector })}
          disabled={isPending || !injectedConnector}
        >
          {isPending ? "Menghubungkan…" : "Connect Wallet"}
        </button>
        {!injectedConnector && (
          <div className="error">
            Tidak ada wallet extension terdeteksi. Install MetaMask atau Rabby dulu.
          </div>
        )}
        {error && <div className="error">{error.message}</div>}
      </div>
    );
  }

  const wrongNetwork = chainId !== activeChain.id;

  return (
    <div>
      <div className="row" style={{ alignItems: "center" }}>
        <span className="mono" style={{ flex: "0 0 auto" }}>
          {address?.slice(0, 6)}…{address?.slice(-4)}
        </span>
        <button className="secondary" style={{ flex: "0 0 auto" }} onClick={() => disconnect()}>
          Disconnect
        </button>
      </div>
      {wrongNetwork && (
        <div className="banner" style={{ marginTop: 12, marginBottom: 0 }}>
          Wallet lagi di chain {chainId}, bukan {activeChain.name} ({activeChain.id}).{" "}
          <button
            style={{ marginLeft: 8 }}
            onClick={() => switchChain({ chainId: activeChain.id })}
          >
            Pindah ke {activeChain.name}
          </button>
        </div>
      )}
    </div>
  );
}
