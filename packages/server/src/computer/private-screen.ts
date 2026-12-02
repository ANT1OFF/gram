import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { connectRfbInput, type RfbInput } from "./rfb.ts";

/** A private screen that is up: what it shows, input to it, and the apps started on it. */
export interface LiveScreen {
  readonly width: number;
  readonly height: number;
  /** The screen as it is now, as a JPEG. */
  capture(): Promise<Buffer>;
  pointer(mask: number, x: number, y: number): void;
  key(keysym: number, down: boolean): void;
  /** Starts `command` with the private screen as its only display. */
  open(command: string): void;
  /** Ends the screen and everything started on it. */
  stop(): Promise<void>;
  /** Called once if the screen ends by itself. */
  onEnded(listener: () => void): void;
}

export interface ScreenDriver {
  /** Why this machine can run no private screen, in words for the user; `undefined` when it can. */
  unavailable(): string | undefined;
  start(): Promise<LiveScreen>;
}

/** The headless output the private screen's window is parked on, out of the pointer's reach. */
export const SCREEN_OUTPUT = "GRAM-SCREEN";
const SCREEN_RULE = "gram-agent-screen";
const SCREEN_MODE = { width: 1280, height: 800 };
const UNCROSSABLE_GAP = 8192;
const STEP_MS = 100;
const START_MS = 8_000;
const COMPOSITOR_TRIES = 3;
const HOST_CALL_MS = 3_000;
const CAPTURE_MS = 5_000;

const SCREEN_CONFIG = `hl.monitor({ output = "", mode = "preferred", position = "auto", scale = 1 })
hl.config({
  xwayland = { enabled = false },
  general = { gaps_in = 0, gaps_out = 0, border_size = 0 },
  misc = { disable_hyprland_logo = true, disable_splash_rendering = true, focus_on_activate = true },
  animations = { enabled = false },
  ecosystem = { no_update_news = true, no_donation_nag = true },
})
`;

const LEAVES_SESSION_ALONE = {
  HYPRLAND_NO_SD_VARS: "1",
  HYPRLAND_NO_SD_NOTIFY: "1",
  HYPRLAND_NO_CRASHREPORTER: "1",
  HYPRLAND_NO_RT: "1",
};

interface HostMonitor {
  readonly name: string;
  readonly x: number;
  readonly width: number;
  readonly activeWorkspace: { readonly id: number };
}

interface HostClient {
  readonly address: string;
  readonly pid: number;
  readonly floating: boolean;
  readonly workspace: { readonly id: number };
}

interface ScreenMonitor {
  readonly width: number;
  readonly height: number;
}

interface HostInstance {
  readonly instance: string;
  readonly pid: number;
  readonly wl_socket: string;
}

/** Where the parked output goes: past every other output, with a gap the pointer can't cross. */
export const parkedX = (
  monitors: ReadonlyArray<Pick<HostMonitor, "name" | "x" | "width">>,
): number =>
  Math.max(0, ...monitors.filter((m) => m.name !== SCREEN_OUTPUT).map((m) => m.x + m.width)) +
  UNCROSSABLE_GAP;

const run = (
  file: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  timeout: number,
): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { env, timeout, encoding: "buffer", maxBuffer: 32 * 1024 * 1024 },
      (error, stdout) => {
        if (error === null) resolve(stdout);
        else reject(new Error(`${file} ${args[0] ?? ""} failed: ${error.message}`));
      },
    );
  });

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- hyprctl's own JSON, whose few fields the callers name
const parsed = <T>(json: Buffer): T => JSON.parse(json.toString("utf8")) as T;

const until = async <T>(what: string, read: () => Promise<T | undefined>): Promise<T> => {
  const deadline = Date.now() + START_MS;
  for (;;) {
    const found = await read().catch(() => undefined);
    if (found !== undefined) return found;
    if (Date.now() > deadline) throw new Error(`The private screen didn't start: ${what}.`);
    await sleep(STEP_MS);
  }
};

const removeParkedOutputSync = (env: NodeJS.ProcessEnv): void => {
  spawnSync("hyprctl", ["output", "remove", SCREEN_OUTPUT], { env, timeout: HOST_CALL_MS });
};

const ended = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

const stopChild = async (child: ChildProcess | undefined, group = false) => {
  if (child?.pid === undefined || ended(child)) return;
  const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  try {
    process.kill(group ? -child.pid : child.pid, "SIGTERM");
  } catch {
    return;
  }
  await Promise.race([gone, sleep(2_000)]);
  if (ended(child)) return;
  try {
    process.kill(group ? -child.pid : child.pid, "SIGKILL");
  } catch {
    return;
  }
};

/**
 * A private screen on Hyprland: a second compositor of its own, with its own seat and clipboard,
 * whose window is parked on a headless output of the user's compositor that the pointer can't
 * reach. Apps started on it see only it. Keys and clicks go in through that compositor's own
 * virtual input (`wayvnc`), never the user's seat, and pictures come from it alone (`grim`).
 */
export const hyprlandScreenDriver = (env: NodeJS.ProcessEnv = process.env): ScreenDriver => {
  const runtimeDir = env["XDG_RUNTIME_DIR"];
  const unavailable = () => {
    if (process.platform !== "linux") return "A private screen runs only on Linux so far.";
    if (
      runtimeDir === undefined ||
      env["WAYLAND_DISPLAY"] === undefined ||
      env["HYPRLAND_INSTANCE_SIGNATURE"] === undefined
    )
      return "A private screen needs a Hyprland session so far.";
    return undefined;
  };
  const host = (...args: string[]) => run("hyprctl", args, env, HOST_CALL_MS);
  const hostJson = async <T>(what: string): Promise<T> => parsed<T>(await host("-j", what));
  const evalLua = async (code: string) => {
    const reply = (await host("eval", code)).toString("utf8").trim();
    if (reply !== "ok")
      throw new Error(`Hyprland refused the screen's setup: ${reply.slice(0, 200)}`);
  };

  const start = async (): Promise<LiveScreen> => {
    const why = unavailable();
    if (why !== undefined || runtimeDir === undefined) throw new Error(why);
    const dir = path.join(runtimeDir, `gram-screen-${process.pid}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const config = path.join(dir, "screen.lua");
    writeFileSync(config, SCREEN_CONFIG, { mode: 0o600 });

    let parkedOutput = false;
    let compositor: ChildProcess | undefined;
    let vnc: ChildProcess | undefined;
    let input: RfbInput | undefined;
    let instance: HostInstance | undefined;
    const apps = new Set<ChildProcess>();
    let stopped = false;
    const endedListeners: Array<() => void> = [];

    const atExit = () => {
      for (const child of [vnc, compositor]) if (child?.pid !== undefined) child.kill("SIGKILL");
      for (const app of apps) {
        try {
          if (app.pid !== undefined) process.kill(-app.pid, "SIGKILL");
        } catch {
          continue;
        }
      }
      if (parkedOutput) removeParkedOutputSync(env);
    };
    process.once("exit", atExit);

    const cleanUp = async () => {
      if (stopped) return;
      stopped = true;
      input?.close();
      await stopChild(vnc);
      await Promise.all(Array.from(apps, (app) => stopChild(app, true)));
      await stopChild(compositor);
      await evalLua(`hl.window_rule({ name = "${SCREEN_RULE}", enabled = false })`).catch(
        () => undefined,
      );
      if (parkedOutput) await host("output", "remove", SCREEN_OUTPUT).catch(() => undefined);
      process.removeListener("exit", atExit);
      if (instance !== undefined)
        rmSync(path.join(runtimeDir, "hypr", instance.instance), { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    };

    try {
      let monitors = await hostJson<HostMonitor[]>("monitors");
      if (!monitors.some((m) => m.name === SCREEN_OUTPUT)) {
        await evalLua(
          `hl.monitor({ output = "${SCREEN_OUTPUT}", mode = "${SCREEN_MODE.width}x${SCREEN_MODE.height}@60", position = "${parkedX(monitors)}x0", scale = 1 })`,
        );
        await host("output", "create", "headless", SCREEN_OUTPUT);
      }
      parkedOutput = true;
      const parked = await until("its output didn't appear", async () => {
        monitors = await hostJson<HostMonitor[]>("monitors");
        return monitors.find((m) => m.name === SCREEN_OUTPUT);
      });
      const workspace = parked.activeWorkspace.id;
      await evalLua(
        `hl.window_rule({ name = "${SCREEN_RULE}", enabled = true, match = { class = "^aquamarine$" }, workspace = "${workspace} silent", no_initial_focus = true })`,
      );
      const position = parked.x;
      const open = async () => {
        const child = spawn("Hyprland", ["-c", config], {
          env: { ...env, ...LEAVES_SESSION_ALONE },
          stdio: "ignore",
        });
        compositor = child;
        const found = await until("its compositor didn't come up", async () =>
          (await hostJson<HostInstance[]>("instances")).find((each) => each.pid === child.pid),
        );
        instance = found;
        const window = await until("its window didn't open", async () =>
          (await hostJson<HostClient[]>("clients")).find((each) => each.pid === child.pid),
        );
        const at = `window = "address:${window.address}"`;
        if (window.workspace.id !== workspace)
          await host(
            "dispatch",
            `hl.dsp.window.move({ workspace = "${workspace}", follow = false, ${at} })`,
          );
        if (!window.floating)
          await host("dispatch", `hl.dsp.window.float({ action = "toggle", ${at} })`);
        await host(
          "dispatch",
          `hl.dsp.window.resize({ x = ${SCREEN_MODE.width}, y = ${SCREEN_MODE.height}, relative = false, ${at} })`,
        );
        await host(
          "dispatch",
          `hl.dsp.window.move({ x = ${position}, y = 0, relative = false, ${at} })`,
        );
        child.once("exit", () => {
          if (stopped || compositor !== child) return;
          void cleanUp().then(() => {
            for (const listener of endedListeners) listener();
          });
        });
        return found;
      };
      let found: HostInstance | undefined;
      for (let tries = 1; found === undefined; tries++) {
        try {
          found = await open();
        } catch (error) {
          const failed = compositor;
          compositor = undefined;
          await stopChild(failed);
          if (instance !== undefined)
            rmSync(path.join(runtimeDir, "hypr", instance.instance), {
              recursive: true,
              force: true,
            });
          instance = undefined;
          if (tries >= COMPOSITOR_TRIES) throw error;
        }
      }
      await evalLua(`hl.window_rule({ name = "${SCREEN_RULE}", enabled = false })`);

      const screenEnv: NodeJS.ProcessEnv = {
        ...env,
        WAYLAND_DISPLAY: found.wl_socket,
        HYPRLAND_INSTANCE_SIGNATURE: found.instance,
      };
      delete screenEnv["DISPLAY"];
      const vncSocket = path.join(dir, "vnc");
      vnc = spawn("wayvnc", ["-S", path.join(dir, "ctl"), "-u", vncSocket], {
        env: screenEnv,
        stdio: "ignore",
      });
      await until("its input didn't come up", async () =>
        existsSync(vncSocket) ? true : undefined,
      );
      const rfb = await until("its input didn't answer", () => connectRfbInput(vncSocket));
      input = rfb;
      const sized = await until("its size didn't settle", async () => {
        const [monitor] = parsed<ScreenMonitor[]>(
          await run("hyprctl", ["-j", "monitors"], screenEnv, HOST_CALL_MS),
        );
        return monitor !== undefined && monitor.width > 0 ? monitor : undefined;
      });

      return {
        width: sized.width,
        height: sized.height,
        capture: () => run("grim", ["-c", "-t", "jpeg", "-q", "60", "-"], screenEnv, CAPTURE_MS),
        pointer: (mask, x, y) => rfb.pointer(mask, x, y),
        key: (keysym, down) => rfb.key(keysym, down),
        open: (command) => {
          const app = spawn("sh", ["-c", command], {
            env: screenEnv,
            stdio: "ignore",
            detached: true,
          });
          apps.add(app);
          app.once("exit", () => apps.delete(app));
          app.once("error", () => apps.delete(app));
        },
        stop: cleanUp,
        onEnded: (listener) => void endedListeners.push(listener),
      };
    } catch (error) {
      await cleanUp();
      throw error;
    }
  };

  return { unavailable, start };
};
