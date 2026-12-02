import type { CompanionCommand } from "@gram/contracts/desktop-bridge";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { app, BrowserWindow, type Rectangle } from "electron";

import type { WindowContext } from "@gram/shell/electron";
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
    readonly url: Promise<string>;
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
    if (!win.isDestroyed()) void win.loadURL(url);
  });
  return win;
}

/**
 * Companion mode's own window: small, frameless, transparent and above other windows, loading the
 * companion page on the app's origin, which the main window's boot already signed in. Links leave
 * it through `openLink` as they leave the main window.
 */
export function installCompanionWindow(
  ipc: ShellIpc,
  context: WindowContext,
  appUrl: () => string | undefined,
  log: { warn(details: object, message: string): void },
  openAppWindow: () => void,
) {
  const warn = (message: string, error?: unknown) => log.warn({ err: error }, message);
  if (PLATFORM.ownProcess) {
    const host = installCompanionHost(ipc, {
      appUrl: () => urlOnceServerAnswers(appUrl),
      openAppWindow,
      openLink: (url, win) => {
        if (win !== undefined) void context.openLink(url, win);
      },
      log: warn,
    });
    return withKeys(ipc, host.command, host.open, warn);
  }
  const create = (bounds: Rectangle): BrowserWindow =>
    createCompanionBrowserWindow(bounds, {
      preloadPath: context.preloadPath,
      openLink: (url, win) => void context.openLink(url, win),
      url: urlOnceServerAnswers(appUrl).then((url) => `${new URL(url).origin}/?surface=companion`),
    });
  let tray: ReturnType<typeof createCompanionTray> | undefined;
  const companion = installCompanion(ipc, {
    create,
    title: TITLE,
    storePath: join(app.getPath("userData"), "companion.json"),
    log: (message, error) => log.warn({ err: error }, message),
    openAppWindow,
    onChange: (open) => (open ? tray?.show() : tray?.hide()),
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
  const launch = companionLaunch(process.argv);
  void urlOnceServerAnswers(appUrl).then(() => {
    if (launch?.command !== undefined) companion.command(launch.command);
    else if (launch !== undefined) companion.open();
    else companion.reopen();
  });
  return withKeys(ipc, companion.command, () => companion.open(), warn);
}

function withKeys(
  ipc: ShellIpc,
  command: (command: CompanionCommand) => void,
  open: () => void,
  log: (message: string, error?: unknown) => void,
) {
  watchCompanionKeys(command);
  installCompanionGlobalKeys(ipc, command, log);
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
