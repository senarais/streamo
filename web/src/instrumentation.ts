/**
 * Next.js calls `register()` once per server process, before the first request.
 * This is where the chain watcher is started so alerts keep flowing even when
 * nobody has opened a page yet — the overlay must not have to be "warmed up".
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // Imported lazily: this module is also evaluated in the edge runtime bundle,
  // where node:fs (used by the store) does not exist.
  const { startWatcher } = await import("./server/watcher");
  startWatcher();
}
