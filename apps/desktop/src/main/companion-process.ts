import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { app, BrowserWindow, ipcMain, net, session } from "electron";

import { Channels } from "@gram/shell/channels";
import {
  grantPermission,
  isTrustedSenderUrl,
  parseNotification,
  permissionCheckAsk,
  permissionRequestAsk,
} from "@gram/shell/core";
import {
  installCompanion,
  installCompanionGlobalKeys,
  readSetupEntry,
} from "@gram/shell/modules/companion";
import { notify, withdrawNotification } from "@gram/shell/electron";
import { createShellIpc } from "@gram/shell/modules/ipc";

import {
  lines,
  readToCompanion,
  type FromCompanion,
  type ToCompanion,
} from "./companion-protocol.ts";
import { installCompanionSpeech } from "./companion-speech.ts";
import { createCompanionTray } from "./companion-tray.ts";
import { companionTrayIcon, createCompanionBrowserWindow, TITLE } from "./companion-window.ts";

const send = (message: FromCompanion) => process.stdout.write(`${JSON.stringify(message)}\n`);

app.setName("Gram companion");
app.setDesktopName("gram-companion.desktop");
if (process.platform === "win32") app.setAppUserModelId("dev.gram.companion");

let onMessage: (handle: (message: ToCompanion) => void) => void = () => undefined;
let booted = false;
const boot = new Promise<Extract<ToCompanion, { type: "boot" }>>((resolve) => {
  const pending: ToCompanion[] = [];
  let handle: ((message: ToCompanion) => void) | undefined;
  process.stdin.on(
    "data",
    lines((line) => {
      const message = readToCompanion(line);
      if (message === undefined) return;
      if (message.type === "boot" && !booted) {
        booted = true;
        resolve(message);
      } else if (handle === undefined) pending.push(message);
      else handle(message);
    }),
  );
  process.stdin.on("end", () => app.quit());
  onMessage = (next) => {
    handle = next;
    for (const message of pending.splice(0)) next(message);
  };
});

if (!app.requestSingleInstanceLock()) app.exit(0);

const answered = async (origin: string): Promise<void> => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await net.fetch(`${origin}/`, { method: "HEAD" });
      return;
    } catch {
      await sleep(Math.min(250 * (attempt + 1), 2000));
    }
  }
};

void app.whenReady().then(async () => {
  send({ type: "signIn" });
  const { url, storePath } = await boot;
  let origin = new URL(url).origin;
  const trusted = new Set([origin]);
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(
      grantPermission(permissionRequestAsk(permission, details, contents.getURL()), trusted),
    ),
  );
  session.defaultSession.setPermissionCheckHandler((_contents, permission, checkOrigin, details) =>
    grantPermission(permissionCheckAsk(permission, checkOrigin, details), trusted),
  );
  const ipc = createShellIpc(ipcMain, (event) =>
    isTrustedSenderUrl(event.senderFrame?.url, trusted),
  );
  ipc.on(Channels.notify, (event, input) => {
    const notification = parseNotification(input);
    if (notification) notify(notification, BrowserWindow.fromWebContents(event.sender));
  });
  ipc.on(Channels.notificationWithdraw, (_event, id) => {
    if (typeof id === "string") withdrawNotification(id);
  });
  const speech = installCompanionSpeech(ipc, (message) => process.stderr.write(`${message}\n`));
  app.on("will-quit", () => void speech.shutdown());
  let tray: ReturnType<typeof createCompanionTray> | undefined;
  let keys: ReturnType<typeof installCompanionGlobalKeys> | undefined;
  let quitting = false;
  let shown: BrowserWindow | undefined;
  let unused: string | undefined = url;
  let started = false;
  const nextUrl = () => {
    started = true;
    const next = unused ?? `${origin}/`;
    unused = undefined;
    return next;
  };
  const companion = installCompanion(ipc, {
    create: (bounds): BrowserWindow => {
      started = false;
      return (shown = createCompanionBrowserWindow(bounds, {
        preloadPath: join(__dirname, "../preload/index.js"),
        openLink: (link) => send({ type: "openLink", url: link }),
        url: answered(origin).then(nextUrl),
      }));
    },
    title: TITLE,
    storePath,
    log: (message, error) =>
      process.stderr.write(
        error === undefined
          ? `${message}\n`
          : `${message}: ${error instanceof Error ? error.message : String(error)}\n`,
      ),
    showApp: (threadId) =>
      send(threadId === undefined ? { type: "showApp" } : { type: "showApp", threadId }),
    onWorkspaces: (list) => tray?.setWorkspaces(list),
    onQuiet: (quiet) => tray?.setQuiet(quiet),
    shareSetup: (entry) => send({ type: "setup", ...entry }),
    onChange: (open) => {
      keys?.companionOpen(open);
      if (open) {
        tray?.show();
        send({ type: "opened" });
        return;
      }
      tray?.hide();
      if (!quitting) send({ type: "closed" });
      app.quit();
    },
  });
  keys = installCompanionGlobalKeys(
    ipc,
    (command) => companion.command(command),
    (message, error) =>
      process.stderr.write(
        error === undefined
          ? `${message}\n`
          : `${message}: ${error instanceof Error ? error.message : String(error)}\n`,
      ),
  );
  tray = createCompanionTray({
    icon: companionTrayIcon,
    toggleShown: () => companion.toggleShown(),
    showApp: () => send({ type: "showApp" }),
    close: () => void companion.close(),
    quit: () => send({ type: "quitApp" }),
    pickWorkspace: (workspaceId) => companion.pickWorkspace(workspaceId),
    doNotDisturb: (choice) => companion.doNotDisturb(choice),
  });
  app.on("before-quit", () => {
    quitting = true;
  });
  app.on("second-instance", () => companion.open());
  app.on("window-all-closed", () => undefined);
  onMessage((message) => {
    if (message.type === "show") companion.open();
    if (message.type === "close") void companion.close();
    if (message.type === "boot") {
      const next = new URL(message.url).origin;
      if (next !== origin) {
        trusted.clear();
        trusted.add(next);
        origin = next;
      }
      unused = message.url;
      void answered(origin).then(() => {
        if (started && unused !== undefined && shown !== undefined && !shown.isDestroyed())
          void shown.loadURL(nextUrl());
      });
    }
    if (message.type === "command") companion.command(message.command);
    if (message.type === "setup") {
      const entry = readSetupEntry(message);
      if (entry !== undefined) companion.takeSetup(entry);
    }
  });
  companion.open();
});
