import { NextResponse, type NextRequest } from "next/server";
import { store } from "@/server/store";
import type { StreamerSettings } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ handle: string }> }) {
  const { handle } = await ctx.params;
  return NextResponse.json({ settings: store.settings(handle) });
}

/**
 * Overlay settings are cosmetic (volume, TTS language, hold time) and are keyed
 * by handle without auth — this runs on the streamer's own machine. Do not add
 * anything money-related here without adding wallet-signature auth first.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ handle: string }> }) {
  const { handle } = await ctx.params;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const patch: Partial<StreamerSettings> = {};
  if (typeof body.ttsEnabled === "boolean") patch.ttsEnabled = body.ttsEnabled;
  if (typeof body.soundEnabled === "boolean") patch.soundEnabled = body.soundEnabled;
  if (typeof body.ttsLang === "string" && body.ttsLang.length <= 10) patch.ttsLang = body.ttsLang;
  if (typeof body.holdMs === "number" && Number.isFinite(body.holdMs)) {
    patch.holdMs = Math.min(Math.max(body.holdMs, 0), 30_000);
  }
  if (typeof body.volume === "number" && Number.isFinite(body.volume)) {
    patch.volume = Math.min(Math.max(body.volume, 0), 1);
  }
  if (body.minAmountByToken && typeof body.minAmountByToken === "object") {
    patch.minAmountByToken = Object.fromEntries(
      Object.entries(body.minAmountByToken as Record<string, unknown>).map(([k, v]) => [
        k,
        String(v),
      ]),
    );
  }

  return NextResponse.json({ settings: store.saveSettings(handle, patch) });
}
