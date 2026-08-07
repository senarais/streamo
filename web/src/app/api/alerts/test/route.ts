import { NextResponse, type NextRequest } from "next/server";
import { parseUnits, formatUnits } from "viem";
import { bus } from "@/server/bus";
import { tokens } from "@/lib/config";
import type { DonationAlert } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Fires a synthetic alert into a streamer's overlay so OBS can be positioned,
 * volume balanced and TTS checked without spending testnet MON.
 *
 * Test alerts are marked `source: "test"` and never touch the donation history
 * or the de-duplication set.
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    /* an empty body is fine — everything below has a default */
  }

  const handle = String(body.handle ?? "").trim().toLowerCase();
  if (!handle) {
    return NextResponse.json({ error: "handle is required" }, { status: 400 });
  }

  const symbol = String(body.symbol ?? tokens[0].symbol);
  const token = tokens.find((t) => t.symbol.toLowerCase() === symbol.toLowerCase()) ?? tokens[0];
  const amountInput = String(body.amount ?? "1");

  let amount: bigint;
  try {
    amount = parseUnits(amountInput, token.decimals);
  } catch {
    return NextResponse.json({ error: `invalid amount: ${amountInput}` }, { status: 400 });
  }

  const isAddress = /^0x[0-9a-fA-F]{40}$/.test(handle);

  const alert: DonationAlert = {
    key: `test:${Date.now()}`,
    id: "0",
    // When the overlay was opened by handle we don't know the address, and we
    // don't need it — the bus routes on whichever channel is populated.
    streamer: isAddress ? handle : "0x0000000000000000000000000000000000000000",
    handle: isAddress ? "" : handle,
    donor: "0x000000000000000000000000000000000000dead",
    token: token.address,
    symbol: token.symbol,
    decimals: token.decimals,
    amount: amount.toString(),
    amountFormatted: formatUnits(amount, token.decimals).replace(/\.?0+$/, ""),
    name: String(body.name ?? "Test Donatur"),
    message: String(
      body.message ?? "Ini alert percobaan dari Streamo. Kalau kedengeran, TTS-nya udah jalan!",
    ),
    timestamp: Math.floor(Date.now() / 1000),
    txHash: "0x",
    blockNumber: "0",
    source: "test",
  };

  bus.publish(alert);

  return NextResponse.json({
    ok: true,
    delivered: bus.listenerCount(isAddress ? `addr:${handle}` : `handle:${handle}`),
    alert,
  });
}
