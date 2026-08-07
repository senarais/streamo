import { NextResponse } from "next/server";
import { store } from "@/server/store";
import { watcherStatus } from "@/server/watcher";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The streamer directory, rebuilt from `StreamerRegistered` events by the
 * watcher. `syncing` tells the client the replay is still in flight so the
 * home page can say "still loading" instead of "nobody has registered".
 */
export async function GET() {
  const status = watcherStatus();
  return NextResponse.json({
    streamers: store.streamers(),
    syncing: status.syncing,
    configured: status.configured,
    blocksBehind: status.blocksBehind,
  });
}
