import { monadTestnet, monad } from "viem/chains";
import type { Address, Chain } from "viem";

/**
 * Single source of truth for chain + contract wiring.
 *
 * Everything is driven by env vars so the app can be pointed at a fresh
 * deployment without touching code. Values prefixed NEXT_PUBLIC_ are inlined
 * into the client bundle at build time — never put a private key here.
 */

function readAddress(value: string | undefined): Address | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(trimmed)) return null;
  return trimmed.toLowerCase() as Address;
}

const chainId = Number(process.env.NEXT_PUBLIC_CHAIN_ID ?? "10143");

export const activeChain: Chain = chainId === monad.id ? monad : monadTestnet;

/** RPC used by both the browser and the server-side watcher. */
export const rpcUrl =
  process.env.NEXT_PUBLIC_RPC_URL?.trim() || activeChain.rpcUrls.default.http[0];

/** The deployed StreamoDonations rail. `null` until the contract is deployed. */
export const donationsAddress = readAddress(process.env.NEXT_PUBLIC_DONATIONS_ADDRESS);

export const explorerUrl =
  process.env.NEXT_PUBLIC_EXPLORER_URL?.trim() ||
  activeChain.blockExplorers?.default.url ||
  "https://testnet.monadexplorer.com";

export const isConfigured = donationsAddress !== null;

/**
 * Block the contract was deployed in. The watcher replays from here on a cold
 * start so the dashboard shows the streamer's full donation history instead of
 * only what happened while the server happened to be running.
 *
 * Printed by `forge script script/Deploy.s.sol:Deploy`; also recoverable from
 * `contracts/broadcast/Deploy.s.sol/<chainId>/run-latest.json`.
 */
export const startBlock: bigint | null = (() => {
  const raw = process.env.NEXT_PUBLIC_START_BLOCK?.trim();
  if (!raw || !/^\d+$/.test(raw)) return null;
  return BigInt(raw);
})();

export type TokenConfig = {
  /** `null` symbolises native MON, matching the contract's address(0) sentinel. */
  address: Address | null;
  symbol: string;
  decimals: number;
};

/** Native MON is always donatable; ERC-20s appear only when their env var is set. */
const erc20Tokens: TokenConfig[] = [
  { env: process.env.NEXT_PUBLIC_TOKEN_MUSDC, symbol: "mUSDC", decimals: 6 },
  { env: process.env.NEXT_PUBLIC_TOKEN_MBTC, symbol: "mBTC", decimals: 8 },
].flatMap((t) => {
  const address = readAddress(t.env);
  return address ? [{ address, symbol: t.symbol, decimals: t.decimals }] : [];
});

export const tokens: TokenConfig[] = [
  { address: null, symbol: activeChain.nativeCurrency.symbol, decimals: 18 },
  ...erc20Tokens,
];

export function tokenFor(address: string | null | undefined): TokenConfig {
  if (!address || address === "0x0000000000000000000000000000000000000000") {
    return tokens[0];
  }
  const found = tokens.find((t) => t.address === address.toLowerCase());
  // Unknown token: still render something truthful rather than lying about units.
  return found ?? { address: address.toLowerCase() as Address, symbol: "TOKEN", decimals: 18 };
}

/**
 * Gas limits. Monad charges on `gas_limit`, NOT gas used, so an inflated limit
 * costs the donor real money. These are ceilings used only when on-chain
 * estimation is unavailable — the happy path always estimates first.
 *
 * Measured with `forge test` (Ethereum schedule): donate ~84k, donateERC20 ~42k,
 * register ~53k. Monad prices cold account access at 10.1k (vs 2.6k) and cold
 * SLOAD/SSTORE at 8.1k (vs 2.1k), which adds ~25-35k to these calls.
 */
export const gasCeilings = {
  donateNative: 200_000n,
  donateErc20: 220_000n,
  approve: 80_000n,
  register: 120_000n,
} as const;

/** Extra head-room added on top of a successful `estimateGas`, in percent. */
export const gasBufferPercent = 15n;
