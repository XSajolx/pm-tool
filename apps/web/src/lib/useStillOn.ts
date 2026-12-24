import { useCallback } from "react";
import { useRouter } from "@tanstack/react-router";

const trim = (path: string) => path.replace(/\/+$/, "") || "/";

/**
 * Says whether the user is still headed for `path`. A page stays mounted while the next page's
 * chunk loads, so an automatic redirect must check this or it takes over the user's own click.
 */
export function useStillOn(path: string) {
  const router = useRouter();
  return useCallback(() => trim(router.latestLocation.pathname) === trim(path), [router, path]);
}
