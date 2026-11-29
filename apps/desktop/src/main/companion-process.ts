import { join } from "node:path";

import { APP_ICONS } from "@gram/contracts/desktop-bridge";
import { app, ipcMain, nativeImage, session, type BrowserWindow } from "electron";

import { isTrustedSenderUrl } from "@gram/shell/core";
import { installCompanion } from "@gram/shell/modules/companion";
import { createShellIpc } from "@gram/shell/modules/ipc";

import { appIconDir } from "./app-icon.ts";
import {
  lines,
  readToCompanion,
  type FromCompanion,
  type ToCompanion,
} from "./companion-protocol.ts";
import { createCompanionTray } from "./companion-tray.ts";
import { createCompanionBrowserWindow, TITLE } from "./companion-window.ts";

const send = (message: FromCompanion) => process.stdout.write(`${JSON.stringify(message)}\n`);

app.setName("Gram companion");
app.setDesktopName("gram-companion.desktop");
if (process.platform === "win32") app.setAppUserModelId("dev.gram.companion");

let onMessage: (handle: (message: ToCompanion) => void) => void = () => undefined;
const boot = new Promise<Extract<ToCompanion, { type: "boot" }>>((resolve) => {
  const pending: ToCompanion[] = [];
  let handle: ((message: ToCompanion) => void) | undefined;
  process.stdin.on(
    "data",
    lines((line) => {
      const message = readToCompanion(line);
      if (message === undefined) return;
      if (message.type === "boot") resolve(message);
      else if (handle === undefined) pending.push(message);
      else handle(message);
    }),
  );
  process.stdin.on("end", () => app.quit());
  onMessage = (next) => {
    handle = next;
    for (const message of pending.splice(0)) next(message);
  };
});

const trayIcon = () => {
  const image = nativeImage.createFromPath(join(appIconDir(), `${APP_ICONS[0]}.png`));
  return image.isEmpty() ? image : image.resize({ width: 32, height: 32 });
};

if (!app.requestSingleInstanceLock()) app.exit(0);

void app.whenReady().then(async () => {
  const { url, storePath } = await boot;
  const origin = new URL(url).origin;
  const trusted = new Set([origin]);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  const ipc = createShellIpc(ipcMain, (event) =>
    isTrustedSenderUrl(event.senderFrame?.url, trusted),
  );
  let tray: ReturnType<typeof createCompanionTray> | undefined;
  let quitting = false;
  const companion = installCompanion(ipc, {
    create: (bounds): BrowserWindow =>
      createCompanionBrowserWindow(bounds, {
        preloadPath: join(__dirname, "../preload/index.js"),
        openLink: (link) => send({ type: "openLink", url: link }),
        url: Promise.resolve(url),
      }),
    title: TITLE,
    storePath,
    showApp: (threadId) =>
      send(threadId === undefined ? { type: "showApp" } : { type: "showApp", threadId }),
    onChange: (open) => {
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
  tray = createCompanionTray({
    icon: trayIcon,
    toggleShown: () => companion.toggleShown(),
    showApp: () => send({ type: "showApp" }),
    close: () => void companion.close(),
    quit: () => send({ type: "quitApp" }),
  });
  app.on("before-quit", () => {
    quitting = true;
  });
  app.on("second-instance", () => companion.open());
  app.on("window-all-closed", () => undefined);
  onMessage((message) => {
    if (message.type === "show") companion.open();
    if (message.type === "close") void companion.close();
  });
  companion.open();
});
