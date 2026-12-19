import { isExternalUrl } from "@gram/contracts";

import { useEmbedShell } from "@/embed/store";
import { askToOpen } from "@/links/link-dialog";

import type { Api } from "./types";

const opensHere = (): boolean => useEmbedShell.getState().hosted;

const inCompanionWindow = (): boolean => window.gram?.companion?.isWindow === true;

const openInTab = (url: string): void => {
  if (isExternalUrl(url)) window.open(url, "_blank", "noopener,noreferrer");
};

/**
 * Opens `url` in the default browser: through the desktop bridge when present, in a new tab when
 * the server is hosted, else through the server's opener.
 */
export const openExternalUrl = async (api: Api, url: string): Promise<void> => {
  const bridge = window.gram;
  if (inCompanionWindow()) openInTab(url);
  else if (bridge?.openExternal) await bridge.openExternal(url);
  else if (opensHere()) openInTab(url);
  else await api.openExternal(url);
};

/**
 * Opens a URL from content the app didn't write, such as a terminal's output: the desktop shell
 * asks before it opens, and in a browser the page asks first.
 */
export const openContentUrl = async (api: Api, url: string): Promise<void> => {
  const bridge = window.gram;
  if (inCompanionWindow()) openInTab(url);
  else if (bridge?.openExternal) await bridge.openExternal(url);
  else if (await askToOpen(url)) {
    if (opensHere()) openInTab(url);
    else await api.openExternal(url);
  }
};
