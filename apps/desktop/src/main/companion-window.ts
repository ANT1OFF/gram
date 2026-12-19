import type { CompanionCommand } from "@gram/contracts/desktop-bridge";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { app, BrowserWindow, session, type Rectangle } from "electron";

import type { WindowContext } from "@gram/shell/electron";
import { grantPermission, permissionCheckAsk, permissionRequestAsk } from "@gram/shell/core";
import {
  installCompanion,
  installCompanionGlobalKeys,
  watchCompanionKeys,
} from "@gram/shell/modules/companion";
import type { ShellIpc } from "@gram/shell/modules/ipc";
import { COMPANION_ARG } from "@gram/shell/preload";

import { appIconDir } from "./app-icon.ts";
import { installCompanionHost } from "./companion-host.ts";
import { companionIconFiles, companionIconPath, companionTrayImage } from "./companion-icon.ts";
import { companionLaunch, relaunchCommand, windowsCommandLine } from "./companion-launcher.ts";
import { companionPlatform } from "./companion-platform.ts";
import type { CompanionSignIn } from "./companion-sign-in.ts";
import { createCompanionTray } from "./companion-tray.ts";

const PLATFORM = companionPlatform(process.platform);

/** The companion's tray icon, sized for where it shows (macOS's menu bar takes a template). */
export const companionTrayIcon = () =>
  companionTrayImage(process.platform, appIconDir(), PLATFORM.trayIconSize);

async function urlOnceServerAnswers(appUrl: () => string | undefined): Promise<string> {
  for (;;) {
    const url = appUrl();
    if (url !== undefined) return url;
    await sleep(250);
  }
}

/** The companion window's title, which window manager rules match it by. */
export const TITLE = "Gram companion";

/**
 * The companion's frameless, transparent window, above other windows, loading `url` once it is
 * known. Links leave it through `openLink`, as they leave the app's windows.
 */
export function createCompanionBrowserWindow(
  bounds: Rectangle,
  options: {
    readonly preloadPath: string;
    readonly openLink: (url: string, win: BrowserWindow) => void;
    readonly url: Promise<string | undefined>;
    /** The session the window keeps its storage in; the default session when absent. */
    readonly partition?: string;
  },
): BrowserWindow {
  const win = new BrowserWindow({
    ...bounds,
    title: TITLE,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: !PLATFORM.taskbar,
    alwaysOnTop: true,
    show: false,
    ...(process.platform === "darwin" ? {} : { icon: companionIconPath(appIconDir()) }),
    webPreferences: {
      preload: options.preloadPath,
      ...(options.partition === undefined ? {} : { partition: options.partition }),
      additionalArguments: [COMPANION_ARG],
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  win.setAlwaysOnTop(true, "floating");
  win.on("page-title-updated", (event) => event.preventDefault());
  if (PLATFORM.allSpaces !== undefined) win.setVisibleOnAllWorkspaces(true, PLATFORM.allSpaces);
  if (PLATFORM.appId !== undefined) {
    const ico = companionIconFiles(appIconDir()).ico;
    win.setAppDetails({
      appId: PLATFORM.appId,
      appIconPath: existsSync(ico) ? ico : process.execPath,
      appIconIndex: 0,
      relaunchCommand: windowsCommandLine(
        relaunchCommand({
          execPath: process.execPath,
          argv: process.argv,
          packaged: app.isPackaged,
          appPath: app.getAppPath(),
          appImage: undefined,
          userData: app.getPath("userData"),
        }),
      ),
      relaunchDisplayName: TITLE,
    });
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    options.openLink(url, win);
    return { action: "deny" };
  });
  const unzoom = () => {
    if (win.isDestroyed()) return;
    win.webContents.setZoomFactor(1);
    void win.webContents.setVisualZoomLevelLimits(1, 1);
  };
  win.webContents.on("did-finish-load", unzoom);
  win.webContents.on("did-navigate", unzoom);
  win.webContents.on("did-navigate-in-page", unzoom);
  win.webContents.on("before-input-event", (event, input) => {
    if ((input.control || input.meta) && ["+", "=", "-", "0"].includes(input.key))
      event.preventDefault();
  });
  win.webContents.on("will-navigate", (event, target) => {
    const from = win.webContents.getURL();
    if (from !== "" && new URL(target).origin === new URL(from).origin) return;
    event.preventDefault();
    options.openLink(target, win);
  });
  void options.url.then((url) => {
    if (url !== undefined && !win.isDestroyed()) void win.loadURL(url);
  });
  return win;
}

/**
 * Where the companion window keeps its storage when it runs in the app's process: apart from the
 * app's windows, so it holds only its own sign-in, never the launch's origin key.
 */
export const COMPANION_PARTITION = "persist:gram-companion";

/** The companion window's session in the app's process. */
export const companionSession = () => session.fromPartition(COMPANION_PARTITION);

/**
 * Companion mode's own window: small, frameless, transparent and above other windows, loading the
 * companion page on the app's origin under a sign-in of its own (`companion-sign-in.ts`), which
 * reaches only what the companion uses and ends when the window closes. Links leave it through
 * `openLink` as they leave the main window.
 */
export function installCompanionWindow(
  ipc: ShellIpc,
  context: WindowContext,
  appUrl: () => string | undefined,
  signIn: Pick<CompanionSignIn, "signIn" | "signOut">,
  log: { warn(details: object, message: string): void },
  openAppWindow: () => void,
) {
  const warn = (message: string, error?: unknown) => log.warn({ err: error }, message);
  if (PLATFORM.ownProcess) {
    const keys = installCompanionGlobalKeys(ipc, (command) => host.command(command), warn);
    const host = installCompanionHost(ipc, {
      serverUp: () => urlOnceServerAnswers(appUrl),
      signIn,
      openAppWindow,
      openLink: (url, win) => {
        if (win !== undefined) void context.openLink(url, win);
      },
      log: warn,
      onChange: (open) => keys.companionOpen(open),
    });
    return {
      ...withKeys(host.command, host.open),
      serverRestarted: host.serverRestarted,
    };
  }
  const own = companionSession();
  const trusted = (): ReadonlySet<string> => {
    const url = appUrl();
    return new Set(url === undefined ? [] : [new URL(url).origin]);
  };
  own.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(
      grantPermission(permissionRequestAsk(permission, details, contents.getURL()), trusted()),
    ),
  );
  own.setPermissionCheckHandler((_contents, permission, origin, details) =>
    grantPermission(permissionCheckAsk(permission, origin, details), trusted()),
  );
  let shown: BrowserWindow | undefined;
  let asking: Promise<string | undefined> | undefined;
  const signedIn = () =>
    (asking ??= urlOnceServerAnswers(appUrl)
      .then(async () => {
        const url = await signIn.signIn();
        if (url === undefined) warn("companion: the server gave no sign-in");
        return url;
      })
      .finally(() => {
        asking = undefined;
      }));
  const create = (bounds: Rectangle): BrowserWindow => {
    const win = createCompanionBrowserWindow(bounds, {
      preloadPath: context.preloadPath,
      openLink: (url, each) => void context.openLink(url, each),
      url: signedIn(),
      partition: COMPANION_PARTITION,
    });
    shown = win;
    win.once("closed", () => {
      if (shown !== win) return;
      shown = undefined;
      signIn.signOut();
    });
    return win;
  };
  let tray: ReturnType<typeof createCompanionTray> | undefined;
  let keys: ReturnType<typeof installCompanionGlobalKeys> | undefined;
  const companion = installCompanion(ipc, {
    create,
    title: TITLE,
    storePath: join(app.getPath("userData"), "companion.json"),
    log: (message, error) => log.warn({ err: error }, message),
    openAppWindow,
    onChange: (open) => {
      keys?.companionOpen(open);
      if (open) tray?.show();
      else tray?.hide();
    },
    onWorkspaces: (list) => tray?.setWorkspaces(list),
    onQuiet: (quiet) => tray?.setQuiet(quiet),
  });
  tray = createCompanionTray({
    icon: companionTrayIcon,
    toggleShown: () => companion.toggleShown(),
    showApp: () => companion.showApp(),
    close: () => void companion.close(),
    quit: () => app.quit(),
    pickWorkspace: (workspaceId) => companion.pickWorkspace(workspaceId),
    doNotDisturb: (choice) => companion.doNotDisturb(choice),
  });
  keys = installCompanionGlobalKeys(ipc, (command) => companion.command(command), warn);
  const launch = companionLaunch(process.argv);
  void urlOnceServerAnswers(appUrl).then(() => {
    if (launch?.command !== undefined) companion.command(launch.command);
    else if (launch !== undefined) companion.open();
    else companion.reopen();
  });
  return {
    ...withKeys(companion.command, () => companion.open()),
    /** The server restarted, ending the companion's sign-in: sign it in again. */
    serverRestarted: () => {
      const win = shown;
      if (win === undefined) return;
      void signedIn().then((url) => {
        if (url !== undefined && shown === win && !win.isDestroyed()) void win.loadURL(url);
      });
    },
  };
}

function withKeys(command: (command: CompanionCommand) => void, open: () => void) {
  watchCompanionKeys(command);
  return {
    openFor: (argv: readonly string[]): boolean => {
      const launch = companionLaunch(argv);
      if (launch === undefined) return false;
      if (launch.command === undefined) open();
      else command(launch.command);
      return true;
    },
  };
}
