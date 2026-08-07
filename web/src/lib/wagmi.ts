import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { activeChain, rpcUrl } from "./config";

/**
 * Wallet wiring.
 *
 * Only the `injected` connector is enabled: it covers MetaMask, Rabby, OKX,
 * Phantom and every other browser extension without needing an API key or a
 * hosted project id, so the app runs the moment it is cloned. Add
 * `walletConnect({ projectId })` here if mobile wallets are needed later.
 */
export const wagmiConfig = createConfig({
  chains: [activeChain],
  connectors: [injected()],
  transports: {
    [activeChain.id]: http(rpcUrl),
  },
  // Server-render the tree, then hydrate the wallet state on the client.
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
