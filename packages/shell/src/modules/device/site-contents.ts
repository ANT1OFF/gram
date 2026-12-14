import { createHash } from "node:crypto";
import type { BrowserWindow, WebContents, WebPreferences } from "electron";

import { markDecisionWindow } from "../../electron/decision-windows.ts";
import type { SiteSignIn } from "./hosted-site-sign-in.ts";
import { makeSiteGestures, type SiteGestures, staysIn } from "./site-gesture.ts";

/**
 * What a hosted server's site holds to wherever it is drawn, a window of its own (`site-window.ts`)
 * or the main window's pane (`site-pane.ts`): one partition per server, kept, the same web
 * preferences and preload, and the same rules for where its pages may go.
 */

export const partitionOf = (origin: string) =>
  `persist:gram-hosted-site-${createHash("sha256").update(origin).digest("hex").slice(0, 32)}`;

export const onOrigin = (url: string, origin: string): boolean => {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
};

export const siteWebPreferences = (partition: string, preload: string): WebPreferences => ({
  partition,
  preload,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  webviewTag: false,
  navigateOnDragDrop: false,
  safeDialogs: true,
  spellcheck: true,
});

/** What the site's places share: its grant registry, its partitions' rules and its sign-in. */
export interface SiteShared {
  readonly preload: string;
  readonly openLink: (url: string, from: BrowserWindow) => void;
  /** Seals `partition` once: every permission, device and download refused in it. */
  readonly seal: (partition: string) => void;
  /**
   * `contents` is `origin`'s site for `workspace`, drawn in `owner`: its calls are answered, as a
   * window's are, and a dialog one asks for is drawn over `owner`.
   */
  readonly register: (
    contents: WebContents,
    origin: string,
    workspace: string,
    owner: BrowserWindow,
  ) => SiteGestures;
  /**
   * The one-time sign-in for a new place of `workspace`, asked only when the app's page `from`
   * had the person's own click or Enter just before, which that one gesture spends.
   */
  readonly signInFor: (
    from: WebContents,
    origin: string,
    workspace: string,
  ) => Promise<SiteSignIn | undefined>;
}

const ONE_LINK_PROMPT_IN_MS = 3_000;

/** Gestures in `contents`, for its turn grants: keys, buttons, and a navigation that forgets them. */
export const watchSiteGestures = (contents: WebContents, elapsed?: () => number): SiteGestures => {
  const gestures = makeSiteGestures(elapsed);
  contents.on("before-input-event", (_event, input) => gestures.input(input));
  contents.on("input-event", (_event, input) => {
    if (input.type === "mouseDown") gestures.pointer();
  });
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) gestures.navigated();
  });
  return gestures;
};

/**
 * Keeps `contents`, `origin`'s site, where a site may be: what `stays` keeps (in a window, any
 * `https:` page, since its title names another host) stays, anything else and every new window
 * goes through the app's link-trust prompt for `owner`, one prompt in three seconds. While `handingOff()` says the one-time sign-in's request is under way, a redirect off the
 * origin is refused and `refused()` loads the page instead, so its headers go nowhere else.
 */
export const guardSite = (
  contents: WebContents,
  origin: string,
  owner: BrowserWindow,
  shared: Pick<SiteShared, "openLink">,
  handoff: { readonly handingOff: () => boolean; readonly refused: () => void },
  stays: (url: string) => boolean = (url) => staysIn(url, origin),
): void => {
  markDecisionWindow(contents);
  let offered = -Infinity;
  const offer = (url: string) => {
    const now = performance.now();
    if (now - offered < ONE_LINK_PROMPT_IN_MS) return;
    offered = now;
    shared.openLink(url, owner);
  };
  contents.setWindowOpenHandler(({ url }) => {
    offer(url);
    return { action: "deny" };
  });
  const stay = (event: { preventDefault(): void; url: string }) => {
    if (handoff.handingOff() && !onOrigin(event.url, origin)) {
      event.preventDefault();
      handoff.refused();
      return;
    }
    if (stays(event.url)) return;
    event.preventDefault();
    offer(event.url);
  };
  contents.on("will-navigate", stay);
  contents.on("will-redirect", stay);
  contents.on("select-bluetooth-device", (event, _devices, choose) => {
    event.preventDefault();
    choose("");
  });
};
