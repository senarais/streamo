import type { Config } from "wagmi";
import { getPublicClient } from "wagmi/actions";
import type { Abi, Address } from "viem";
import { gasBufferPercent } from "./config";

/**
 * Monad charges gas on the transaction's `gas_limit`, not on the gas actually
 * consumed. Two consequences drive everything in this file:
 *
 *  1. An inflated limit is money out of the donor's pocket, so we never let the
 *     wallet pick one. MetaMask's fallback when `eth_estimateGas` reverts is a
 *     very large limit, which on Monad the user would actually pay for.
 *  2. If estimation fails the transaction would revert anyway, so surfacing the
 *     error is strictly better than sending a doomed transaction with a
 *     guessed limit.
 */

export class GasEstimationError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "GasEstimationError";
  }
}

type EstimateArgs = {
  config: Config;
  account: Address;
  address: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
  value?: bigint;
  /**
   * Expected upper bound for this call. Purely a tripwire: exceeding it is
   * logged, never enforced — capping a limit below what the chain says the call
   * needs would just turn a working transaction into an out-of-gas revert, and
   * on Monad the donor would still pay for the whole failed limit.
   */
  ceiling: bigint;
};

export async function estimateGasLimit({
  config,
  account,
  address,
  abi,
  functionName,
  args,
  value,
  ceiling,
}: EstimateArgs): Promise<bigint> {
  // wagmi v3 dropped `estimateContractGas` from its action set, so go through
  // the underlying viem public client, which still exposes it.
  const client = getPublicClient(config);
  if (!client) throw new GasEstimationError("RPC client tidak tersedia.");

  let estimate: bigint;
  try {
    estimate = await client.estimateContractGas({
      account,
      address,
      abi,
      functionName,
      args,
      value,
    });
  } catch (err) {
    // Deliberately do NOT fall back to a guessed limit: a failing estimate means
    // the call reverts, and sending it anyway burns the donor's gas for nothing.
    throw new GasEstimationError(humanizeRevert(err), err);
  }

  const withBuffer = estimate + (estimate * gasBufferPercent) / 100n;

  if (withBuffer > ceiling) {
    console.warn(
      `[streamo/gas] ${functionName} estimated ${withBuffer} gas, above the ` +
        `expected ${ceiling}. Using the estimate, but this is worth looking at.`,
    );
  }

  return withBuffer;
}

/**
 * Turn viem's very long contract-revert dumps into the one line a donor needs.
 * The custom error names come straight from StreamoDonations.
 */
export function humanizeRevert(err: unknown): string {
  const text = err instanceof Error ? `${err.message}\n${(err as { details?: string }).details ?? ""}` : String(err);

  const known: Array<[RegExp, string]> = [
    [/NotRegistered/, "Streamer ini belum terdaftar di kontrak Streamo."],
    [/ZeroAmount/, "Jumlah donasi tidak boleh nol."],
    [/NameTooLong/, "Nama terlalu panjang (maksimal 32 karakter)."],
    [/MessageTooLong/, "Pesan terlalu panjang (maksimal 280 karakter)."],
    [/HandleTaken/, "Handle ini sudah dipakai orang lain."],
    [/AlreadyRegistered/, "Wallet ini sudah punya handle."],
    [/HandleTooShort/, "Handle minimal 3 karakter."],
    [/HandleTooLong/, "Handle maksimal 24 karakter."],
    [/HandleInvalidCharacter/, "Handle hanya boleh huruf, angka, dan underscore."],
    [/NativeTransferFailed/, "Wallet streamer menolak menerima transfer."],
    [/ERC20InsufficientAllowance/, "Approve token dulu sebelum donasi."],
    [/ERC20InsufficientBalance/, "Saldo token kamu tidak cukup."],
    [/insufficient funds/i, "Saldo MON tidak cukup untuk donasi + gas."],
    [/User rejected|denied transaction|User denied/i, "Transaksi dibatalkan di wallet."],
  ];

  for (const [pattern, message] of known) {
    if (pattern.test(text)) return message;
  }

  const firstLine = text.split("\n")[0]?.trim();
  return firstLine || "Transaksi gagal.";
}

/** Current base fee, so the UI can show what a given gas limit will really cost. */
export async function currentGasPrice(config: Config): Promise<bigint | null> {
  try {
    const client = getPublicClient(config);
    if (!client) return null;
    return await client.getGasPrice();
  } catch {
    return null;
  }
}
