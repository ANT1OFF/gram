import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  session as sessions,
  type WebContents,
  webContents as allContents,
} from "electron";
import type { SignedTurnGrant } from "@gram/contracts";
import type { HostedSiteAgent, HostedSiteAgentLogin } from "@gram/contracts/desktop-bridge";
import { agentLoginDialog } from "./agent-login-dialog.ts";
import type { AgentLoginConfirmed, AgentLoginFacts, SiteFetch } from "./agent-login.ts";
import type { SiteSignIn } from "./hosted-site-sign-in.ts";
import { HOSTED_SITE_AGENT_LOGIN, HOSTED_SITE_TURN_GRANT } from "./site-channel.ts";
import {
  guardSite,
  onOrigin,
  partitionOf,
  type SiteShared,
  siteWebPreferences,
  watchSiteGestures,
} from "./site-contents.ts";
import {
  fromSitePage,
  type SiteGestures,
  siteAgentOf,
  siteThreadIdOf,
  siteTitle,
} from "./site-gesture.ts";
import { makeSitePanes } from "./site-pane.ts";

/**
 * A hosted server's own site in a window of its own (`docs/design/personal-device.md`, "The
 * hosted site window"): the server's pages, signed in to there as in a browser, in a session
 * partition of that server's alone, with none of the app's bridge. Its preload gives the page one
 * call, a turn grant for the message the person is sending, which the main process answers only
 * for the server's own top page, right after the person pressed Enter or clicked in the window,
 * and only while this machine lends to the workspace the window was opened for.
 *
 * And one more, `sendAgentLogin`, which sends an agent's login on this computer to the server
 * (`agent-login.ts`). Main takes it only from the server's own top page, its address and its
 * document both of the server's origin as main sees them now; only on a click or Enter main itself
 * saw in that window just before, on that page, one no other call used, a turn grant's included;
 * only while the window is focused and shown, no debugger is attached to it and the app takes no
 * remote debugger, so input a CDP client dispatched counts for nothing; at most once a minute a
 * window, one at a time; and only for an agent the app knows. Any other call is answered
 * `refused`, with nothing read. A taken call is dropped, before the dialog and again before
 * anything is sent, once its page is no longer there as it was (`SiteAgentLoginCall.current`).
 */

/** How long a window that lost the person's focus while its login was read may take to get it back. */
export const AGENT_LOGIN_REFOCUS_MS = 3_000;

/**
 * Whether `contents` has the focus, or gets it back within `ms` as `elapsed` counts it, a focus
 * that comes later than that counting for nothing.
 */
export const refocused = (
  contents: WebContents,
  ms: number,
  elapsed: () => number = () => performance.now(),
): Promise<boolean> => {
  if (contents.isFocused()) return Promise.resolve(true);
  const from = elapsed();
  return new Promise((resolve) => {
    const back = () => {
      clearTimeout(timer);
      resolve(!contents.isDestroyed() && contents.isFocused() && elapsed() - from <= ms);
    };
    const timer = setTimeout(() => {
      contents.removeListener("focus", back);
      resolve(false);
    }, ms);
    contents.once("focus", back);
  });
};

/** How often one window may ask for an agent's login. */
export const AGENT_LOGIN_EVERY_MS = 60_000;

/** A taken `sendAgentLogin` call, for the device to answer. */
export interface SiteAgentLoginCall {
  readonly origin: string;
  readonly workspace: string;
  readonly agent: HostedSiteAgent;
  /**
   * Shows the app's own dialog over the site's window, only while the page is there as it was and
   * its window has the person's focus, or gets it back within `AGENT_LOGIN_REFOCUS_MS`, as it does
   * once an OS prompt for a keyring closes, and only when `still` holds as it is about to open,
   * with the page and both it and its window focused then: true only when the person chose to send.
   */
  readonly confirm: (facts: AgentLoginFacts, still: () => boolean) => Promise<AgentLoginConfirmed>;
  /** A request on the site's own session, its cookie and nobody else's. */
  readonly fetch: SiteFetch;
  /**
   * Whether the page that asked is still there as it was: the same document, of the server's
   * origin, shown, its window open, and no debugger attached.
   */
  readonly current: () => boolean;
  /** Whether the page that asked is still there to be answered: the same document, not closed. */
  readonly there: () => boolean;
  /**
   * Whether its window has the person's focus now: asked before anything on this computer is
   * read, and not after, since the OS's own prompt for a keyring takes the focus itself.
   */
  readonly focused: () => boolean;
}

export interface SiteWindowsOptions {
  /** The preload that gives the page `window.gramHostedSite`, and nothing else. */
  readonly preload: string;
  readonly turnGrant: (
    origin: string,
    workspace: string,
    thread: string,
  ) => SignedTurnGrant | undefined;
  /** The person opened a page of `workspace` on `origin`'s site, or came back to its window. */
  readonly visited?: (origin: string, workspace: string) => void;
  /** A link the site opens elsewhere, through the app's link-trust prompt. */
  readonly openLink: (url: string, from: BrowserWindow) => void;
  /**
   * A one-time sign-in to `origin`'s site for a new window of `workspace` (`hosted-site-sign-in.ts`),
   * which the window loads in place of the page, so it opens signed in as the app is. Asked only
   * when the app's page that opened it had the person's own click or Enter just before, which no
   * script can make, so a page of the app can't sign a window in by itself.
   */
  readonly signIn?: (origin: string, workspace: string) => Promise<SiteSignIn | undefined>;
  /** Answers a `sendAgentLogin` call main took. Absent: every one is refused. */
  readonly agentLogin?: (call: SiteAgentLoginCall) => Promise<HostedSiteAgentLogin>;
  /** The platform the dialog is worded for. */
  readonly platform?: NodeJS.Platform;
  /** A clock that only goes forward, for the once-a-minute rule. */
  readonly elapsed?: () => number;
  /** Whether the app takes a remote debugger (`--remote-debugging-port` or `-pipe`). */
  readonly debuggable?: () => boolean;
}

interface Site {
  readonly origin: string;
  readonly workspace: string;
  readonly gestures: SiteGestures;
  readonly owner: BrowserWindow;
  readonly shown: () => boolean;
}

const frameOf = (
  contents: WebContents,
  frame: { readonly url: string; readonly origin: string } | null | undefined,
) => ({
  mainFrame: frame !== null && frame !== undefined && frame === contents.mainFrame,
  url: frame?.url,
  origin: frame?.origin,
});

const takesRemoteDebugger = () =>
  app.commandLine.hasSwitch("remote-debugging-port") ||
  app.commandLine.hasSwitch("remote-debugging-pipe");

const REFUSED: HostedSiteAgentLogin = { outcome: "refused" };

const DENY_ALL = () => false;

export const makeSiteWindows = (options: SiteWindowsOptions) => {
  const open = new Map<string, BrowserWindow>();
  const sites = new WeakMap<WebContents, Site>();
  const sealed = new Set<string>();
  const pressed = new WeakMap<WebContents, SiteGestures>();
  const watch = (contents: WebContents) => {
    if (!pressed.has(contents)) pressed.set(contents, watchSiteGestures(contents));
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
    if (!fromSitePage(frameOf(event.sender, event.senderFrame), site.origin)) return null;
    const threadId = siteThreadIdOf(arg);
    if (threadId === undefined || !site.gestures.take()) return null;
    return options.turnGrant(site.origin, site.workspace, threadId) ?? null;
  });

  const elapsed = options.elapsed ?? (() => performance.now());
  const debuggable = options.debuggable ?? takesRemoteDebugger;
  const askedAt = new WeakMap<WebContents, number>();
  const documents = new WeakMap<WebContents, number>();
  let asking = false;
  ipcMain.removeHandler(HOSTED_SITE_AGENT_LOGIN);
  ipcMain.handle(HOSTED_SITE_AGENT_LOGIN, async (event, arg: unknown) => {
    const contents = event.sender;
    const site = sites.get(contents);
    const answer = options.agentLogin;
    if (site === undefined || answer === undefined) return REFUSED;
    if (!fromSitePage(frameOf(contents, event.senderFrame), site.origin)) return REFUSED;
    const document = documents.get(contents) ?? 0;
    const current = () =>
      !contents.isDestroyed() &&
      !site.owner.isDestroyed() &&
      (documents.get(contents) ?? 0) === document &&
      fromSitePage(frameOf(contents, contents.mainFrame), site.origin) &&
      !contents.debugger.isAttached() &&
      !debuggable() &&
      site.shown();
    if (!current() || !contents.isFocused()) return REFUSED;
    const agent = siteAgentOf(arg);
    if (agent === undefined || asking) return REFUSED;
    const now = elapsed();
    const last = askedAt.get(contents);
    if (last !== undefined && now - last < AGENT_LOGIN_EVERY_MS) return REFUSED;
    if (!site.gestures.take()) return REFUSED;
    askedAt.set(contents, now);
    asking = true;
    const there = () =>
      !contents.isDestroyed() &&
      !site.owner.isDestroyed() &&
      (documents.get(contents) ?? 0) === document;
    const gone = new AbortController();
    const leave = () => gone.abort();
    contents.once("destroyed", leave);
    try {
      return await answer({
        origin: site.origin,
        workspace: site.workspace,
        agent,
        current,
        there,
        focused: () => current() && contents.isFocused(),
        confirm: async (facts, still) => {
          if (!current() || !(await refocused(contents, AGENT_LOGIN_REFOCUS_MS, elapsed)))
            return "refused";
          const shownNow =
            still() &&
            current() &&
            !contents.isDestroyed() &&
            contents.isFocused() &&
            site.owner.isFocused();
          if (!shownNow) return "refused";
          const chosen = await dialog.showMessageBox(
            site.owner,
            agentLoginDialog(facts, options.platform ?? process.platform),
          );
          return chosen.response === 0 && current();
        },
        fetch: async (url, init) => {
          if (!there() || new URL(url).origin !== site.origin) throw new Error("Not sent.");
          return contents.session.fetch(url, {
            method: init.method,
            headers: init.headers,
            ...(init.body === undefined ? {} : { body: init.body }),
            signal: AbortSignal.any([init.signal, gone.signal]),
            credentials: "include",
            redirect: "error",
            cache: "no-store",
          });
        },
      });
    } catch {
      return { outcome: "unavailable" } satisfies HostedSiteAgentLogin;
    } finally {
      if (!contents.isDestroyed()) contents.removeListener("destroyed", leave);
      asking = false;
    }
  });

  const register = (
    contents: WebContents,
    origin: string,
    workspace: string,
    owner: BrowserWindow,
    shown: () => boolean,
  ): SiteGestures => {
    const gestures = watchSiteGestures(contents, options.elapsed);
    const moved = () => documents.set(contents, (documents.get(contents) ?? 0) + 1);
    contents.on("did-start-navigation", (navigation) => {
      if (navigation.isMainFrame && !navigation.isSameDocument) moved();
    });
    contents.on("did-navigate", () => {
      moved();
      options.visited?.(origin, workspace);
    });
    sites.set(contents, { origin, workspace, gestures, owner, shown });
    return {
      ...gestures,
      navigated: () => {
        gestures.navigated();
        moved();
      },
    };
  };
  const signInFor = async (
    from: WebContents,
    origin: string,
    workspace: string,
  ): Promise<SiteSignIn | undefined> =>
    pressed.get(from)?.take() === true
      ? await options.signIn?.(origin, workspace).catch(() => undefined)
      : undefined;
  const shared: SiteShared = {
    preload: options.preload,
    openLink: options.openLink,
    seal,
    register,
    signInFor,
  };
  const panes = makeSitePanes(shared);

  return {
    /** The site in the main window's pane, beside the app's own sidebar (`site-pane.ts`). */
    pane: panes,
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
        options.visited?.(origin, workspace);
        return;
      }
      const partition = partitionOf(origin);
      seal(partition);
      const win = new BrowserWindow({
        width: 1280,
        height: 860,
        show: false,
        title: new URL(origin).host,
        webPreferences: siteWebPreferences(partition, options.preload),
      });
      const contents = win.webContents;
      register(contents, origin, workspace, win, () => win.isVisible() && !win.isMinimized());
      let handingOff = false;
      guardSite(contents, origin, win, options, {
        handingOff: () => handingOff,
        refused: () => {
          handingOff = false;
          void win.loadURL(page).catch(() => undefined);
        },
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
        const signIn = await signInFor(from, origin, workspace);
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
      panes.forget(origin);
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
