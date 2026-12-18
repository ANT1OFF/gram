import type { HostedDeviceDone } from "@gram/contracts/desktop-bridge";
import { BrowserWindow, type Rectangle, type WebContents, WebContentsView } from "electron";

import {
  guardSite,
  onOrigin,
  partitionOf,
  type SiteShared,
  siteWebPreferences,
} from "./site-contents.ts";
import { paneBoundsOf } from "./site-pane-bounds.ts";

interface Pane {
  readonly key: string;
  readonly view: WebContentsView;
  wanted: boolean;
  panePageLoaded: boolean;
  focusOnShow: boolean;
  readonly stopFollowingAppPage: () => void;
  forgetGesture: () => void;
}

/**
 * A hosted server's own site in a pane of the app's main window
 * (`docs/design/hosted-orchestrators-in-sidebar.md`, O1): a `WebContentsView` main lays over the
 * main pane's bounds, with the site window's partition, preload, rules and one-time sign-in, so
 * one sign-in serves both. The app's page only says where the pane is and which workspace it
 * shows; it never sees the view's content and gets no bridge to it. Unlike a window, whose title
 * names another host, the pane keeps to the server's origin: any other page goes through the
 * link-trust prompt. It takes the keys when it first shows, and after an overlay only if it had
 * them. One view per window: another workspace takes its place, and hiding it keeps it for a
 * return.
 */
export const makeSitePanes = (shared: SiteShared) => {
  const panes = new Map<BrowserWindow, Pane>();

  const drop = (win: BrowserWindow, pane: Pane) => {
    pane.stopFollowingAppPage();
    if (panes.get(win) === pane) panes.delete(win);
    if (!win.isDestroyed()) win.contentView.removeChildView(pane.view);
    if (!pane.view.webContents.isDestroyed()) pane.view.webContents.close();
  };

  const showIfReady = (win: BrowserWindow, pane: Pane) => {
    const shown = pane.wanted && pane.panePageLoaded;
    if (pane.view.getVisible() === shown) return;
    if (!shown) pane.focusOnShow = pane.view.webContents.isFocused();
    if (!shown) pane.forgetGesture();
    pane.view.setVisible(shown);
    if (shown && pane.focusOnShow) pane.view.webContents.focus();
    else if (!shown && pane.focusOnShow && !win.isDestroyed()) win.webContents.focus();
  };

  const make = (
    win: BrowserWindow,
    origin: string,
    workspace: string,
    page: string,
    from: WebContents,
  ): Pane => {
    const partition = partitionOf(origin);
    shared.seal(partition);
    const view = new WebContentsView({
      webPreferences: siteWebPreferences(partition, shared.preload),
    });
    view.setVisible(false);
    const hideAsAppPageGoes = () => {
      pane.wanted = false;
      showIfReady(win, pane);
    };
    const navigated = (event: { isMainFrame: boolean; isSameDocument: boolean }) => {
      if (event.isMainFrame && !event.isSameDocument) hideAsAppPageGoes();
    };
    from.on("did-start-navigation", navigated);
    from.on("render-process-gone", hideAsAppPageGoes);
    const pane: Pane = {
      key: `${origin} ${workspace}`,
      view,
      wanted: true,
      panePageLoaded: false,
      focusOnShow: true,
      stopFollowingAppPage: () => {
        from.removeListener("did-start-navigation", navigated);
        from.removeListener("render-process-gone", hideAsAppPageGoes);
      },
      forgetGesture: () => undefined,
    };
    const contents = view.webContents;
    const gestures = shared.register(
      contents,
      origin,
      workspace,
      win,
      () => view.getVisible() && !win.isDestroyed() && win.isVisible(),
    );
    pane.forgetGesture = () => gestures.navigated();
    let step: "handoff" | "pane page" | "loaded" = "pane page";
    const load = () => {
      step = "pane page";
      void contents.loadURL(page).catch(() => undefined);
    };
    guardSite(
      contents,
      origin,
      win,
      shared,
      { handingOff: () => step === "handoff", refused: load },
      (url) => onOrigin(url, origin),
    );
    const landed = () => {
      if (step === "handoff") return load();
      step = "loaded";
      pane.panePageLoaded = true;
      showIfReady(win, pane);
    };
    contents.on("did-navigate", landed);
    contents.on("did-fail-load", (_event, _code, _words, _url, mainFrame) => {
      if (mainFrame) landed();
    });
    win.contentView.addChildView(view);
    win.once("closed", () => {
      pane.stopFollowingAppPage();
      if (panes.get(win) === pane) panes.delete(win);
      if (!contents.isDestroyed()) contents.close();
    });
    void (async () => {
      const signIn = await shared.signInFor(from, origin, workspace);
      if (contents.isDestroyed()) return;
      if (signIn === undefined || !onOrigin(signIn.url, origin)) return load();
      step = "handoff";
      await contents.loadURL(signIn.url, { extraHeaders: signIn.extraHeaders });
    })().catch(() => undefined);
    return pane;
  };

  return {
    /**
     * Shows `page`, `origin`'s pane page for `workspace`, over `bounds` of the app's page in
     * `from` (its own CSS pixels), making the view the first time and moving it after. A new view
     * is signed in only after the person's own click or Enter in that page, as a window is.
     */
    show: (
      origin: string,
      workspace: string,
      page: string,
      bounds: unknown,
      from: WebContents,
    ): HostedDeviceDone => {
      const win = BrowserWindow.fromWebContents(from);
      if (win === null || win.isDestroyed() || win.webContents !== from)
        return { ok: false, why: "Only the app's own window shows a pane." };
      const [width, height] = win.getContentSize();
      const rect: Rectangle | undefined = paneBoundsOf(bounds, from.getZoomFactor(), {
        width: width ?? 0,
        height: height ?? 0,
      });
      if (rect === undefined) return { ok: false, why: "The pane has no room." };
      const there = panes.get(win);
      if (there !== undefined && there.key !== `${origin} ${workspace}`) drop(win, there);
      const kept = panes.get(win);
      const pane = kept ?? make(win, origin, workspace, page, from);
      panes.set(win, pane);
      pane.view.setBounds(rect);
      pane.wanted = true;
      showIfReady(win, pane);
      return { ok: true };
    },
    /** Hides the pane of the app's page in `from`: an overlay over it, or another page. */
    hide: (from: WebContents): void => {
      const win = BrowserWindow.fromWebContents(from);
      const pane = win === null ? undefined : panes.get(win);
      if (win === null || pane === undefined) return;
      pane.wanted = false;
      showIfReady(win, pane);
    },
    /** Closes every pane of `origin`, as the person signs out there. */
    forget: (origin: string): void => {
      for (const [win, pane] of panes) if (pane.key.startsWith(`${origin} `)) drop(win, pane);
    },
  };
};

export type SitePanes = ReturnType<typeof makeSitePanes>;
