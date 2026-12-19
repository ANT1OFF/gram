import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { app, type BrowserWindow } from "electron";

import type { CompanionCommand } from "@gram/contracts/desktop-bridge";

import { appWindows } from "@gram/shell/electron";
import { Channels } from "@gram/shell/channels";
import { createSetupRelay, readSetupEntry } from "@gram/shell/modules/companion";
import type { ShellIpc } from "@gram/shell/modules/ipc";

import { appIconDir } from "./app-icon.ts";
import { companionIconPath } from "./companion-icon.ts";
import { redactBoot } from "./boot-redaction.ts";
import {
  companionDesktopEntry,
  companionLaunch,
  launcherIconPath,
  ownAppImage,
  relaunchCommand,
  writesLauncher,
} from "./companion-launcher.ts";
import { lines, readFromCompanion, type ToCompanion } from "./companion-protocol.ts";
import type { CompanionSignIn } from "./companion-sign-in.ts";

const debugPort = (): readonly string[] => {
  const port = Number(process.env["GRAM_COMPANION_DEBUG_PORT"]);
  return !app.isPackaged && Number.isInteger(port) && port > 0
    ? [`--remote-debugging-port=${port}`]
    : [];
};

/** The switch that makes a launch of the app's binary the companion's own process. */
export const COMPANION_PROCESS_FLAG = "--gram-companion-process";

const openAtLastQuit = (path: string): boolean => {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof value === "object" && value !== null && "open" in value && value.open === true;
  } catch {
    return false;
  }
};
const iconOutlivingTheApp = (
  source: string,
  kept: string,
  log: (message: string, error?: unknown) => void,
): string => {
  try {
    const bytes = readFileSync(source);
    try {
      if (readFileSync(kept).equals(bytes)) return kept;
    } catch {}
    mkdirSync(dirname(kept), { recursive: true });
    copyFileSync(source, kept);
    return kept;
  } catch (error) {
    log("companion: launcher icon", error);
    return source;
  }
};

const installDesktopEntry = (log: (message: string, error?: unknown) => void) => {
  if (process.platform !== "linux") return;
  if (!writesLauncher({ packaged: app.isPackaged, argv: process.argv, env: process.env })) return;
  const dataHome = process.env["XDG_DATA_HOME"] ?? join(homedir(), ".local", "share");
  const dir = join(dataHome, "applications");
  const path = join(dir, "gram-companion.desktop");
  const icon = iconOutlivingTheApp(
    companionIconPath(appIconDir()),
    launcherIconPath(dataHome),
    log,
  );
  let entry: string;
  try {
    entry = companionDesktopEntry(
      relaunchCommand({
        execPath: process.execPath,
        argv: process.argv,
        packaged: app.isPackaged,
        appPath: app.getAppPath(),
        appImage: ownAppImage(process.env, process.execPath),
        userData: app.getPath("userData"),
      }),
      icon,
    );
  } catch (error) {
    log("companion: launcher entry", error);
    return;
  }
  try {
    if (readFileSync(path, "utf8") === entry) return;
  } catch {}
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, entry);
  } catch (error) {
    log("companion: launcher entry", error);
  }
};

const tellClosed = () => {
  for (const each of appWindows()) {
    if (!each.webContents.isDestroyed()) each.webContents.send(Channels.companionClosed);
  }
};

/**
 * The companion as an app of its own: a second process of this binary (`companion-process.ts`)
 * with its own app id, taskbar entry, tray icon and profile. The app starts it, hands it a boot URL
 * of its own sign-in over its stdin, and does what it asks over its stdout: bring the app forward,
 * open a link, quit. Its window is its own; the app's windows stay as they are. The sign-in ends
 * when the process does.
 */
export function installCompanionHost(
  ipc: ShellIpc,
  options: {
    /** Resolves once the server answers. */
    readonly serverUp: () => Promise<unknown>;
    readonly signIn: Pick<CompanionSignIn, "signIn" | "signOut">;
    readonly openAppWindow: () => void;
    readonly openLink: (url: string, window: BrowserWindow | undefined) => void;
    readonly log: (message: string, error?: unknown) => void;
  },
) {
  const storePath = join(app.getPath("userData"), "companion.json");
  let child: ChildProcess | undefined;
  let quitting = false;

  const tell = (message: ToCompanion) => {
    if (child?.stdin?.writable === true) child.stdin.write(`${JSON.stringify(message)}\n`);
  };
  const setup = createSetupRelay({
    toPage: (entry) => tell({ type: "setup", ...entry }),
    toApps: (entry) => {
      for (const each of appWindows())
        if (!each.webContents.isDestroyed()) each.webContents.send(Channels.companionSetup, entry);
    },
  });
  ipc.on(Channels.companionSetup, (_event, input) => {
    const entry = readSetupEntry(input);
    if (entry !== undefined) setup.fromApps(entry);
  });
  ipc.handle(Channels.companionSetupLatest, () => setup.latest());
  const showApp = (threadId?: string) => {
    const target = appWindows().find((each) => !each.isDestroyed());
    if (target === undefined) {
      options.openAppWindow();
      return;
    }
    target.show();
    if (target.isMinimized()) target.restore();
    target.focus();
    if (threadId !== undefined) target.webContents.send(Channels.companionOpenThread, threadId);
  };

  const signIn = async (forChild: ChildProcess) => {
    const url = await options.signIn.signIn();
    if (child !== forChild) return;
    if (url === undefined) {
      options.log("companion: the server gave no sign-in");
      return;
    }
    tell({ type: "boot", url, storePath });
  };

  const open = async (command?: CompanionCommand) => {
    if (child !== undefined) {
      tell(command === undefined ? { type: "show" } : { type: "command", command });
      return;
    }
    await options.serverUp();
    if (quitting) return;
    if (child !== undefined) {
      if (command !== undefined) tell({ type: "command", command });
      return;
    }
    const env = { ...process.env };
    delete env["ELECTRON_RUN_AS_NODE"];
    const started = spawn(
      process.execPath,
      [
        ...(app.isPackaged ? [] : [app.getAppPath()]),
        COMPANION_PROCESS_FLAG,
        `--user-data-dir=${join(app.getPath("userData"), "companion")}`,
        ...process.argv.filter((arg) => arg.startsWith("--ozone-platform")),
        ...debugPort(),
      ],
      { env, stdio: ["pipe", "pipe", "pipe"] },
    );
    child = started;
    for (const entry of setup.latest()) tell({ type: "setup", ...entry });
    started.stdin?.on("error", (error) => options.log("companion: stdin", error));
    started.stderr?.on(
      "data",
      lines((line) => process.stderr.write(`[companion] ${redactBoot(line)}\n`)),
    );
    started.stdout?.on(
      "data",
      lines((line) => {
        const message = readFromCompanion(line);
        if (message === undefined) return;
        if (message.type === "signIn") void signIn(started);
        else if (message.type === "showApp") showApp(message.threadId);
        else if (message.type === "openLink") options.openLink(message.url, appWindows()[0]);
        else if (message.type === "quitApp") app.quit();
        else if (message.type === "closed") tellClosed();
        else if (message.type === "setup") {
          const entry = readSetupEntry(message);
          if (entry !== undefined) setup.fromPage(entry);
        }
      }),
    );
    started.on("exit", () => {
      if (child === started) child = undefined;
      options.signIn.signOut();
      if (!quitting) tellClosed();
    });
    started.on("error", (error) => options.log("companion: process", error));
    if (command !== undefined) tell({ type: "command", command });
    installDesktopEntry(options.log);
  };

  const close = () => {
    if (child === undefined) {
      tellClosed();
      return;
    }
    tell({ type: "close" });
  };

  app.on("before-quit", () => {
    quitting = true;
    child?.stdin?.end();
  });

  ipc.handle(Channels.companionOpen, () => open());
  ipc.handle(Channels.companionClose, () => close());

  void options.serverUp().then(() => {
    const launch = companionLaunch(process.argv);
    if (launch !== undefined || openAtLastQuit(storePath)) void open(launch?.command);
  });

  return {
    /** The server restarted, ending the companion's sign-in: sign it in again. */
    serverRestarted: () => {
      if (child !== undefined) void signIn(child);
    },
    /** A summon or push-to-talk key pressed outside Gram. */
    command: (command: CompanionCommand) => void open(command),
    open: () => void open(),
  };
}
