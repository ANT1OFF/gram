import type { AnyRouter } from "@tanstack/react-router";

const threadOf = (router: AnyRouter): string | undefined => {
  const match = router.state.matches.find(({ routeId }) => routeId === "/t/$threadId");
  const params: Readonly<Record<string, string | undefined>> = match?.params ?? {};
  return params["threadId"];
};

/**
 * Tells `heard` which thread the window is on (`ShellContributions.onThread`), from the router and
 * not from anything a layout draws. Returns what stops it.
 */
export const hearOpenThread = (
  router: AnyRouter,
  heard: ((threadId: string | undefined) => void) | undefined,
): (() => void) => {
  if (heard === undefined) return () => undefined;
  let told: { readonly threadId: string | undefined } | undefined;
  return router.subscribe("onResolved", () => {
    const threadId = threadOf(router);
    if (told !== undefined && told.threadId === threadId) return;
    told = { threadId };
    heard(threadId);
  });
};
