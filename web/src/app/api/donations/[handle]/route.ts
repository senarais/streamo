import { NextResponse, type NextRequest } from "next/server";
import { store } from "@/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Recent donations for a streamer, newest first. Accepts a handle or an address. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ handle: string }> }) {
  const { handle } = await ctx.params;
  const limit = Math.min(Number(req.nextUrl.searchParams.get("limit") ?? "50") || 50, 200);
  return NextResponse.json({ donations: store.history(handle, limit) });
}
