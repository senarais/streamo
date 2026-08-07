import { createPublicClient, http } from "viem";
import { activeChain, rpcUrl } from "@/lib/config";

/**
 * Server-side RPC client, shared by the watcher and the instant-notify route.
 *
 * Held on globalThis so `next dev` hot reloads don't leak a new HTTP agent (and
 * a new set of in-flight requests) on every file save.
 */
const globalRef = globalThis as unknown as {
  __streamoPublicClient?: ReturnType<typeof createClient>;
};

function createClient() {
  return createPublicClient({
    chain: activeChain,
    transport: http(rpcUrl, {
      // Monad blocks are ~400ms; a slow RPC is better retried than waited on.
      timeout: 12_000,
      retryCount: 2,
      retryDelay: 250,
    }),
  });
}

export const publicClient = (globalRef.__streamoPublicClient ??= createClient());
