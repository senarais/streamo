import { NextResponse, type NextRequest } from "next/server";
import { synthesize } from "@/server/tts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Returns spoken audio for the overlay.
 *
 * On failure this answers 503 rather than an error page, which is the overlay's
 * cue to fall back to the browser's own `speechSynthesis`. That fallback works
 * in Chrome/Firefox but generally not in OBS, so a 503 here means "no voice on
 * stream" — the dashboard surfaces it.
 */
export async function GET(req: NextRequest) {
  const text = req.nextUrl.searchParams.get("text") ?? "";
  const lang = req.nextUrl.searchParams.get("lang") ?? "id";

  if (!text.trim()) {
    return NextResponse.json({ error: "text is required" }, { status: 400 });
  }

  try {
    const { audio, contentType, provider } = await synthesize(text, lang);
    return new NextResponse(new Uint8Array(audio), {
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(audio.length),
        // The same donation text is fetched at most a couple of times; let the
        // browser reuse it if an alert is replayed.
        "Cache-Control": "public, max-age=3600",
        "X-TTS-Provider": provider,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: "tts unavailable", detail: message }, { status: 503 });
  }
}
