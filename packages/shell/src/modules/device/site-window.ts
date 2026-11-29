import { createHash } from "node:crypto";
import {
  app,
  BrowserWindow,
  ipcMain,
  session as sessions,
  type WebContents,
  webContents as allContents,
} from "electron";
import type { SignedTurnGrant } from "@gram/contracts";
import { markDecisionWindow } from "../../electron/decision-windows.ts";
import type { SiteSignIn } from "./hosted-site-sign-in.ts";
import { HOSTED_SITE_TURN_GRANT } from "./site-channel.ts";
import {
  fromSitePage,
  makeSiteGestures,
  type SiteGestures,
  siteThreadIdOf,
  siteTitle,
  staysIn,
} from "./site-gesture.ts";

/**
 * A hosted server's own site in a window of its own (`docs/design/personal-device.md`, "The
 * hosted site window"): the server's pages, signed in to there as in a browser, in a session
 * partition of that server's alone, with none of the app's bridge. Its preload gives the page one
 * call, a turn grant for the message the person is sending, which the main process answers only
 * for the server's own top page, right after the person pressed Enter or clicked in the window,
 * and only while this machine lends to the workspace the window was opened for.
 */

export interface SiteWindowsOptions {
  /** The preload that gives the page `window.gramHostedSite`, and nothing else. */
  readonly preload: string;
  readonly turnGrant: (
    origin: string,
    workspace: string,
    thread: string,
  ) => SignedTurnGrant | undefined;
  /** A link the site opens elsewhere, through the app's link-trust prompt. */
  readonly openLink: (url: string, from: BrowserWindow) => void;
  /**
   * A one-time sign-in to `origin`'s site for a new window of `workspace` (`hosted-site-sign-in.ts`),
   * which the window loads in place of the page, so it opens signed in as the app is. Asked only
   * when the app's page that opened it had the person's own click or Enter just before, which no
   * script can make, so a page of the app can't sign a window in by itself.
   */
  readonly signIn?: (origin: string, workspace: string) => Promise<SiteSignIn | undefined>;
}

interface Site {
  readonly origin: string;
  readonly workspace: string;
  readonly gestures: SiteGestures;
}

const partitionOf = (origin: string) =>
  `persist:gram-hosted-site-${createHash("sha256").update(origin).digest("hex").slice(0, 32)}`;

const DENY_ALL = () => false;
const onOrigin = (url: string, origin: string): boolean => {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
};
const ONE_LINK_PROMPT_IN_MS = 3_000;

export const makeSiteWindows = (options: SiteWindowsOptions) => {
  const open = new Map<string, BrowserWindow>();
  const sites = new WeakMap<WebContents, Site>();
  const sealed = new Set<string>();
  const pressed = new WeakMap<WebContents, SiteGestures>();
  const watch = (contents: WebContents) => {
    if (pressed.has(contents)) return;
    const gestures = makeSiteGestures();
    pressed.set(contents, gestures);
    contents.on("before-input-event", (_event, input) => gestures.input(input));
    contents.on("input-event", (_event, input) => {
      if (input.type === "mouseDown") gestures.pointer();
    });
    contents.on("did-start-navigation", (event) => {
      if (event.isMainFrame && !event.isSameDocument) gestures.navigated();
    });
  };
  for (const contents of allContents.getAllWebContents()) watch(contents);
  app.on("web-contents-created", (_event, contents) => watch(contents));

  const seal = (partition: string) => {
    if (sealed.has(partition)) return;
    sealed.add(partition);
    const kept = sessions.fromPartition(partition);
    kept.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
    kept.setPermissionCheckHandler(DENY_ALL);
    kept.setDevicePermissionHandler(DENY_ALL);
    kept.on("will-download", (event) => event.preventDefault());
    kept.on("select-hid-device", (event, _details, choose) => {
      event.preventDefault();
      choose();
    });
    kept.on("select-serial-port", (event, _ports, _contents, choose) => {
      event.preventDefault();
      choose("");
    });
    kept.on("select-usb-device", (event, _details, choose) => {
      event.preventDefault();
      choose();
    });
  };

  app.on("select-client-certificate", (event, contents, _url, _list, choose) => {
    if (contents === null || !sites.has(contents)) return;
    event.preventDefault();
    choose();
  });
  ipcMain.removeHandler(HOSTED_SITE_TURN_GRANT);
  ipcMain.handle(HOSTED_SITE_TURN_GRANT, (event, arg: unknown) => {
    const site = sites.get(event.sender);
    if (site === undefined) return null;
    const frame = event.senderFrame;
    if (
      !fromSitePage(
        { mainFrame: frame !== null && frame === event.sender.mainFrame, url: frame?.url },
        site.origin,
      )
    )
      return null;
    const threadId = siteThreadIdOf(arg);
    if (threadId === undefined || !site.gestures.take()) return null;
    return options.turnGrant(site.origin, site.workspace, threadId) ?? null;
  });

  return {
    /**
     * Opens the window for `page`, a page of `origin`'s site for `workspace`, for the app's page in
     * `from`, or brings it up.
     */
    open: (origin: string, workspace: string, page: string, from: WebContents): void => {
      const key = `${origin} ${workspace}`;
      const there = open.get(key);
      if (there !== undefined && !there.isDestroyed()) {
        there.show();
        there.focus();
        return;
      }
      const partition = partitionOf(origin);
      seal(partition);
      const win = new BrowserWindow({
        width: 1280,
        height: 860,
        show: false,
        title: new URL(origin).host,
        webPreferences: {
          partition,
          preload: options.preload,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          nodeIntegrationInSubFrames: false,
          webSecurity: true,
          webviewTag: false,
          navigateOnDragDrop: false,
          safeDialogs: true,
          spellcheck: true,
        },
      });
      markDecisionWindow(win.webContents);
      const contents = win.webContents;
      const gestures = makeSiteGestures();
      sites.set(contents, { origin, workspace, gestures });
      contents.on("before-input-event", (_event, input) => gestures.input(input));
      contents.on("input-event", (_event, input) => {
        if (input.type === "mouseDown") gestures.pointer();
      });
      let offered = -Infinity;
      const offer = (url: string) => {
        const now = performance.now();
        if (now - offered < ONE_LINK_PROMPT_IN_MS) return;
        offered = now;
        options.openLink(url, win);
      };
      contents.setWindowOpenHandler(({ url }) => {
        offer(url);
        return { action: "deny" };
      });
      let handingOff = false;
      const stay = (event: { preventDefault(): void; url: string }) => {
        if (handingOff && !onOrigin(event.url, origin)) {
          handingOff = false;
          event.preventDefault();
          void win.loadURL(page).catch(() => undefined);
          return;
        }
        if (staysIn(event.url, origin)) return;
        event.preventDefault();
        offer(event.url);
      };
      contents.on("will-navigate", stay);
      contents.on("will-redirect", stay);
      contents.on("did-start-navigation", (event) => {
        if (event.isMainFrame && !event.isSameDocument) gestures.navigated();
      });
      contents.on("select-bluetooth-device", (event, _devices, choose) => {
        event.preventDefault();
        choose("");
      });
      const retitle = (words: string) => win.setTitle(siteTitle(contents.getURL(), origin, words));
      contents.on("did-navigate", () => {
        handingOff = false;
        retitle("");
      });
      contents.on("page-title-updated", (event, title) => {
        event.preventDefault();
        retitle(title);
      });
      win.once("ready-to-show", () => win.show());
      win.on("closed", () => {
        if (open.get(key) === win) open.delete(key);
      });
      open.set(key, win);
      void (async () => {
        const signIn =
          pressed.get(from)?.take() === true
            ? await options.signIn?.(origin, workspace).catch(() => undefined)
            : undefined;
        if (win.isDestroyed()) return;
        handingOff = signIn !== undefined && onOrigin(signIn.url, origin);
        await (handingOff && signIn !== undefined
          ? win.loadURL(signIn.url, { extraHeaders: signIn.extraHeaders })
          : win.loadURL(page));
      })().catch(() => undefined);
    },
    /**
     * As the person signs out of `origin`: closes its windows and clears what their partition
     * kept (cookies, storage, cache), so nothing signed in to it stays on this machine.
     */
    forget: async (origin: string): Promise<void> => {
      for (const [key, win] of open)
        if (key.startsWith(`${origin} `)) {
          open.delete(key);
          if (!win.isDestroyed()) win.destroy();
        }
      const kept = sessions.fromPartition(partitionOf(origin));
      await kept.clearStorageData();
      await kept.clearCache();
    },
    /** Closes the windows of a server, or of every server. */
    close: (origin?: string): void => {
      for (const [key, win] of open)
        if (origin === undefined || key.startsWith(`${origin} `)) {
          open.delete(key);
          if (!win.isDestroyed()) win.destroy();
        }
    },
  };
};

export type SiteWindows = ReturnType<typeof makeSiteWindows>;
