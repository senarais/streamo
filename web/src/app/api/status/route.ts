import { NextResponse } from "next/server";
import { watcherStatus } from "@/server/watcher";
import { bus } from "@/server/bus";
import { publicClient } from "@/server/chain";
import { activeChain, rpcUrl, donationsAddress, tokens } from "@/lib/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One-stop diagnostic. When an overlay stays blank this answers the three
 * questions worth asking: is the RPC reachable, is the watcher advancing, and
 * is the overlay actually connected?
 */
export async function GET() {
  let blockNumber: string | null = null;
  let rpcError: string | null = null;

  try {
    blockNumber = (await publicClient.getBlockNumber()).toString();
  } catch (err) {
    rpcError = err instanceof Error ? err.message : String(err);
  }

  return NextResponse.json({
    chain: { id: activeChain.id, name: activeChain.name, rpcUrl },
    rpc: { blockNumber, error: rpcError },
    contract: donationsAddress,
    tokens: tokens.map((t) => ({ symbol: t.symbol, address: t.address, decimals: t.decimals })),
    watcher: watcherStatus(),
    overlays: { total: bus.listenerCount(), byChannel: bus.channelCounts() },
  });
}
