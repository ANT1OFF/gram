import { createHash } from "node:crypto";
import type { BrowserWindow, Input, WebContents, WebPreferences } from "electron";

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
   * window's are, while `shown` says it is on screen, and a dialog one asks for is drawn over
   * `owner`. Forgetting through what it returns (`navigated`, as the pane hides) also ends any
   * call for an agent's login its page has under way, as a new page there would.
   */
  readonly register: (
    contents: WebContents,
    origin: string,
    workspace: string,
    owner: BrowserWindow,
    shown: () => boolean,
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

/**
 * Tells `gestures` the keys and buttons pressed in `contents`, only while no page is on its way in
 * and no debugger is attached, and has it forget them as a navigation starts or commits, the
 * contents lose focus, or a debugger leaves, so one made for one page, or dispatched by a
 * debugger, is never spent by another.
 */
export const watchSiteInput = (
  contents: WebContents,
  gestures: {
    readonly input: (input: Input) => void;
    readonly pointer: () => void;
    readonly navigated: () => void;
  },
): void => {
  let navigating = false;
  const counts = () => !navigating && !contents.debugger.isAttached();
  contents.on("before-input-event", (_event, input) => {
    if (counts()) gestures.input(input);
  });
  contents.on("input-event", (_event, input) => {
    if (input.type === "mouseDown" && counts()) gestures.pointer();
  });
  contents.on("did-start-navigation", (event) => {
    if (!event.isMainFrame || event.isSameDocument) return;
    navigating = true;
    gestures.navigated();
  });
  contents.on("did-navigate", () => {
    navigating = false;
    gestures.navigated();
  });
  contents.on("did-stop-loading", () => {
    navigating = false;
  });
  contents.on("blur", () => gestures.navigated());
  contents.debugger.on("detach", () => gestures.navigated());
};

/** Gestures in `contents`, for its calls (`watchSiteInput`). */
export const watchSiteGestures = (contents: WebContents, elapsed?: () => number): SiteGestures => {
  const gestures = makeSiteGestures(elapsed);
  watchSiteInput(contents, gestures);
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
