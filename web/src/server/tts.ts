/**
 * Text-to-speech for the OBS overlay.
 *
 * Why server-side: OBS's Browser Source is CEF, which ships without any speech
 * engine wired up — `speechSynthesis.getVoices()` returns an empty list there,
 * so the browser API silently does nothing on the machine that matters most.
 * The overlay therefore asks the server for real audio bytes and only falls
 * back to `speechSynthesis` when this endpoint is unavailable (normal browsers).
 *
 * Providers are tried in order of quality; the Google endpoint needs no API key,
 * so the default install speaks out of the box.
 */

/** Google's tw-ob endpoint rejects anything much longer than ~200 chars. */
const CHUNK_CHARS = 180;
const MAX_TEXT_CHARS = 600;
const CACHE_ENTRIES = 60;

export type TtsResult = { audio: Buffer; contentType: string; provider: string };

/** Split on word boundaries so the seams between chunks don't cut words in half. */
export function chunkText(text: string, size = CHUNK_CHARS): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= size) return clean ? [clean] : [];

  const chunks: string[] = [];
  let current = "";
  for (const word of clean.split(" ")) {
    // A single word longer than the limit still has to be broken up.
    if (word.length > size) {
      if (current) {
        chunks.push(current);
        current = "";
      }
      for (let i = 0; i < word.length; i += size) chunks.push(word.slice(i, i + size));
      continue;
    }
    if (current.length + word.length + 1 > size) {
      chunks.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

async function googleTts(text: string, lang: string): Promise<TtsResult> {
  const chunks = chunkText(text);
  const parts: Buffer[] = [];

  for (let i = 0; i < chunks.length; i++) {
    const url =
      `https://translate.google.com/translate_tts?ie=UTF-8` +
      `&q=${encodeURIComponent(chunks[i])}` +
      `&tl=${encodeURIComponent(lang)}` +
      `&client=tw-ob&total=${chunks.length}&idx=${i}&textlen=${chunks[i].length}`;

    const res = await fetch(url, {
      headers: {
        // Without a browser UA this endpoint answers 403.
        "User-Agent":
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36",
        Referer: "https://translate.google.com/",
      },
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) throw new Error(`google tts ${res.status} on chunk ${i + 1}/${chunks.length}`);
    parts.push(Buffer.from(await res.arrayBuffer()));
  }

  if (parts.length === 0) throw new Error("nothing to speak");
  // MP3 is a bare sequence of self-describing frames, so concatenating the
  // per-chunk responses yields one continuously playable stream.
  return { audio: Buffer.concat(parts), contentType: "audio/mpeg", provider: "google" };
}

async function elevenLabsTts(text: string): Promise<TtsResult> {
  const apiKey = process.env.ELEVENLABS_API_KEY!;
  const voiceId = process.env.ELEVENLABS_VOICE_ID || "21m00Tcm4TlvDq8ikWAM";

  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
      "Content-Type": "application/json",
      Accept: "audio/mpeg",
    },
    body: JSON.stringify({ text, model_id: "eleven_multilingual_v2" }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) throw new Error(`elevenlabs ${res.status}: ${await res.text().catch(() => "")}`);
  return {
    audio: Buffer.from(await res.arrayBuffer()),
    contentType: "audio/mpeg",
    provider: "elevenlabs",
  };
}

const cache = new Map<string, TtsResult>();

export async function synthesize(rawText: string, lang: string): Promise<TtsResult> {
  const text = rawText.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT_CHARS);
  if (!text) throw new Error("empty text");

  const cacheKey = `${lang}::${text}`;
  const hit = cache.get(cacheKey);
  if (hit) return hit;

  const providers: Array<() => Promise<TtsResult>> = [];
  if (process.env.ELEVENLABS_API_KEY) providers.push(() => elevenLabsTts(text));
  providers.push(() => googleTts(text, lang));

  let lastError: unknown;
  for (const provider of providers) {
    try {
      const result = await provider();
      // Simple FIFO eviction — the working set is one stream's worth of alerts.
      if (cache.size >= CACHE_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(cacheKey, result);
      return result;
    } catch (err) {
      lastError = err;
      console.error("[streamo/tts] provider failed:", err instanceof Error ? err.message : err);
    }
  }

  throw lastError instanceof Error ? lastError : new Error("all TTS providers failed");
}
