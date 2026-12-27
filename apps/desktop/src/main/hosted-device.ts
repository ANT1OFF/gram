import { homedir, hostname } from "node:os";
import { isAbsolute, join } from "node:path";
import { type HostedDevice, killRunningCommands } from "@gram/shell/modules/device";
import {
  type AgyPlaces,
  agyPlaces,
  makeSiteWindows,
  readAgyLogin,
} from "@gram/shell/modules/device/main";
import { defaultDataDir } from "@gram/server/logging";
import type { BrowserWindow } from "electron";

/**
 * This machine as a personal device of a hosted control plane, in the main process: made while
 * the hosted features setting (`hosting.enabled`) is on, which the server tells main as
 * `{ type: "embedding", on }`, and closed when it goes off or the app quits. Nothing is made, read
 * or kept while it is off. The design is `docs/design/personal-device.md`.
 */

/** Whether the hosted features are on, from the server's `{ type: "embedding", on }` message. */
export const embeddingFromMessage = (message: unknown): boolean | null => {
  if (typeof message !== "object" || message === null) return null;
  const { type, on } = message as { type?: unknown; on?: unknown };
  return type === "embedding" && typeof on === "boolean" ? on : null;
};

/** What a made device holds beside itself, to end with it. */
export interface MadeDevice {
  readonly device: HostedDevice;
  /** Ends what was made with it: presence, the asks. */
  readonly end: () => void;
}

export interface DeviceHostOptions {
  /**
   * Makes the device; called once the app is ready, and only while the setting is on. `stopping`
   * is aborted when the app quits or the setting goes off before it is made
   * (`HostedDeviceOptions.stopping`).
   */
  readonly make: (stopping: AbortSignal) => Promise<MadeDevice>;
  readonly ready: () => Promise<void>;
  readonly failed: (error: unknown) => void;
  /** The device came or went, for the windows that show it. */
  readonly changed?: () => void;
}

export interface DeviceHost {
  /** The server said the setting is on, or off. */
  readonly setEmbedding: (on: boolean) => void;
  /** The device while the setting is on and it was made. */
  readonly device: () => HostedDevice | undefined;
  /**
   * Ends the device until the server says the setting is on again, as an update does: its
   * restarted server says so, and one that didn't restart leaves it off.
   */
  readonly stop: () => Promise<void>;
  /** Ends the device, as a quit does: nothing is made after. */
  readonly close: () => Promise<void>;
}

/**
 * Follows the setting: one device at a time, made after the last one closed, and none after a
 * quit. A setting turned off and on again while one is being made gets the newest answer.
 */
export const createDeviceHost = (options: DeviceHostOptions): DeviceHost => {
  let wanted = false;
  let closed = false;
  let made: MadeDevice | undefined;
  let making: AbortController | undefined;
  let turning: Promise<void> = Promise.resolve();

  const end = async () => {
    const was = made;
    made = undefined;
    if (was === undefined) return;
    options.changed?.();
    try {
      await was.device.close();
    } finally {
      was.end();
    }
  };

  const follow = async () => {
    if (!wanted || closed) return end();
    if (made !== undefined) return;
    await options.ready();
    if (!wanted || closed) return;
    const stopping = new AbortController();
    making = stopping;
    const next = await options.make(stopping.signal).finally(() => {
      if (making === stopping) making = undefined;
    });
    if (!wanted || closed) {
      await next.device.close().finally(next.end);
      return;
    }
    made = next;
    options.changed?.();
  };

  let queued = false;
  const turn = () => {
    if (queued) return turning;
    queued = true;
    turning = turning
      .catch(() => undefined)
      .then(() => {
        queued = false;
        return follow();
      })
      .catch((error: unknown) => options.failed(error));
    return turning;
  };

  return {
    setEmbedding: (on) => {
      if (on === wanted) return;
      wanted = on;
      if (!on) making?.abort();
      void turn();
    },
    device: () => made?.device,
    stop: async () => {
      wanted = false;
      making?.abort();
      killRunningCommands();
      await turn();
    },
    close: async () => {
      closed = true;
      making?.abort();
      killRunningCommands();
      await turn();
    },
  };
};

/** The machine's name as the server lists it. */
export const machineName = (): string => hostname().replace(/\.local$/, "") || "Computer";

/** Where the agents keep their logins when they are configured elsewhere than home. */
export const agentHomes = (env: Readonly<Record<string, string | undefined>>): Array<string> =>
  ["CLAUDE_CONFIG_DIR", "CODEX_HOME"]
    .map((name) => env[name])
    .filter((value): value is string => typeof value === "string" && isAbsolute(value));

/** The device's files, in the app's own data folder, which no lent folder may contain. */
export const deviceDataDir = (dataDir: string): string => join(dataDir, "device");

/** The ask's colours: the windows' own background and text, and the palette's others. */
export const askColorsFor = (
  window: { readonly background: string; readonly foreground: string },
  dark: boolean,
) => ({
  background: window.background,
  foreground: window.foreground,
  muted: dark ? "#bfbfbf" : "#525259",
  border: dark ? "#2d2d2d" : "#cdcdce",
  accent: dark ? "#346bf1" : "#1b4ed8",
  onAccent: "#ffffff",
  warning: dark ? "#ffb900" : "#8a5a00",
  fill: window.background,
  edge: dark ? "#2d2d2d" : "#cdcdce",
});

/** The platform a lent machine names itself by. */
export const devicePlatform = (platform: NodeJS.Platform): "darwin" | "linux" | "win32" =>
  platform === "darwin" || platform === "win32" ? platform : "linux";

/**
 * The folder Gram's own server runs Antigravity on (`agy acp --gemini-dir`), in its data folder:
 * the server's `antigravityGeminiDir`, which keeps a copy of the person's login file where there
 * is no keyring.
 */
export const ownAntigravityDir = (dataDir: string): string =>
  join(dataDir, "antigravity-owned-home", ".gemini");

/**
 * Opens a server's site for a workspace in its window (`site-window.ts`), whose calls are
 * answered by the device of the moment: none while there is none. `forget` closes a server's
 * windows and panes and clears what they kept, as the person signs out there; `pane` shows the
 * site in a pane of the main window (`site-pane.ts`). An agent's login the site asks for is read
 * from `places` (`agent-login-read.ts`): by default where `agy` keeps it for the person running
 * the app, and in the folder Gram's own server runs it on.
 */
export const siteOpener = (
  host: Pick<DeviceHost, "device">,
  openLink: (url: string, from: BrowserWindow) => Promise<boolean>,
  preload: string,
  places: AgyPlaces | undefined = agyPlaces({
    platform: process.platform,
    home: homedir(),
    ownGeminiDir: ownAntigravityDir(defaultDataDir()),
    env: process.env,
  }),
) => {
  const windows = makeSiteWindows({
    preload,
    turnGrant: (origin, workspace, thread) => host.device()?.turnGrant(origin, workspace, thread),
    visited: (origin, workspace) => host.device()?.dialSoon(origin, workspace),
    signIn: async (origin, workspace) => host.device()?.siteSignIn(origin, workspace),
    openLink: (url, from) => void openLink(url, from),
    ...(places === undefined
      ? {}
      : {
          agentLogin: async (call) =>
            (await host.device()?.sendAgentLogin(call.origin, call.workspace, call.agent, {
              read: () => readAgyLogin(places),
              confirm: call.confirm,
              fetch: call.fetch,
              current: call.current,
              there: call.there,
              focused: call.focused,
            })) ?? { outcome: "refused" },
        }),
  });
  return Object.assign(windows.open, { forget: windows.forget, pane: windows.pane });
};
