import { Logger } from "@nestjs/common";

const logger = new Logger("AfterResponse");

/**
 * Work that should not hold up the answer (an e-mail). A serverless instance may be frozen the moment the answer is
 * sent, so on Vercel the platform is told to wait for it: this is what `waitUntil` from `@vercel/functions` does.
 */
export function afterResponse(work: Promise<unknown>) {
  const safe = work.catch((err: unknown) => logger.warn((err as Error).message));
  const vercel = (globalThis as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } | undefined } | undefined>)[Symbol.for("@vercel/request-context")];
  vercel?.get?.()?.waitUntil?.(safe);
}
