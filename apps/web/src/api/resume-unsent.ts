import { OUTGOING_KEY } from "@/stores/outgoing-key";

import type { Api } from "./types";

/**
 * Goes on with the messages a reload of this tab cut off, whatever page it opens on. Only a tab
 * that holds some loads what that takes.
 */
export const resumeUnsent = async (api: Api): Promise<void> => {
  if (typeof sessionStorage === "undefined" || sessionStorage.getItem(OUTGOING_KEY) === null)
    return;
  const { resumeOutgoing } = await import("@/composer/outbox");
  resumeOutgoing(api);
};
