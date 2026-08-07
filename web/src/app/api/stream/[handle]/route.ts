import type { NextRequest } from "next/server";
import { bus, channelFor } from "@/server/bus";
import { store } from "@/server/store";
import type { DonationAlert } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Heartbeat cadence. OBS's CEF will silently drop an idle socket otherwise. */
const HEARTBEAT_MS = 15_000;

/**
 * Server-Sent Events feed consumed by the OBS overlay.
 *
 * `handle` accepts either a registered handle (`/api/stream/sena`) or a raw
 * address (`/api/stream/0xabc…`) — see `channelFor`.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ handle: string }> }) {
  const { handle } = await ctx.params;
  const channel = channelFor(handle);

  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let heartbeat: NodeJS.Timeout | null = null;

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;

      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
          );
        } catch {
          // Controller already torn down by an abrupt disconnect.
          closed = true;
        }
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        unsubscribe?.();
        if (heartbeat) clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };

      send("ready", {
        channel,
        settings: store.settings(handle),
        serverTime: Date.now(),
      });

      unsubscribe = bus.subscribe(channel, (alert: DonationAlert) => send("donation", alert));

      // Comment frames keep proxies and CEF from garbage-collecting the socket.
      heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: ping ${Date.now()}\n\n`));
        } catch {
          cleanup();
        }
      }, HEARTBEAT_MS);
      heartbeat.unref?.();

      req.signal.addEventListener("abort", cleanup);
    },
    cancel() {
      unsubscribe?.();
      if (heartbeat) clearInterval(heartbeat);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      // `no-transform` stops compression middleware from buffering the stream.
      "Cache-Control": "no-cache, no-store, no-transform, must-revalidate",
      Connection: "keep-alive",
      // Disables proxy buffering on nginx, which would otherwise hold events
      // back until the buffer fills — i.e. alerts arriving minutes late.
      "X-Accel-Buffering": "no",
    },
  });
}
