import { NextResponse, type NextRequest } from "next/server";
import { isHex } from "viem";
import { ingestTransaction } from "@/server/watcher";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Low-latency hint from the donor's browser: "my donation tx just confirmed".
 *
 * The tx hash is the only thing accepted, and it is immediately re-read from the
 * chain — amounts, names and messages all come from the on-chain receipt, never
 * from the request body. A forged hash simply finds no `Donation` log and is a
 * no-op, so this endpoint cannot be used to inject fake alerts.
 *
 * If this call never happens the donation still fires from the block poller;
 * this only shaves the polling interval off the alert latency.
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const txHash = (body as { txHash?: unknown })?.txHash;
  if (typeof txHash !== "string" || !isHex(txHash) || txHash.length !== 66) {
    return NextResponse.json({ error: "txHash must be a 32-byte hex string" }, { status: 400 });
  }

  try {
    const result = await ingestTransaction(txHash);
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // A receipt that isn't indexed yet is normal, not an error worth 500-ing on:
    // the poller will pick the donation up within a second either way.
    return NextResponse.json({ delivered: 0, found: 0, status: "pending", message }, { status: 202 });
  }
}
