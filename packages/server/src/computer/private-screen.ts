import {
  execFile,
  spawn,
  spawnSync,
  type ChildProcess,
  type SpawnOptions,
} from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { connectRfbInput, type RfbInput } from "./rfb.ts";
import {
  endMarked,
  plainSegment,
  profilesRoot,
  reapStaleScreens,
  removeInstanceFolder,
  removeRecord,
  removeScreenFolders,
  SCREEN_MARK,
  SCREEN_OUTPUT,
  signalMarked,
  startedAt,
  writeRecord,
  type ScreenRecord,
} from "./screen-reaper.ts";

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
  /** Ends what a server that died left running here; resolves once it has. */
  reap(): Promise<void>;
}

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
  readonly activeWorkspace: { readonly id: number; readonly name: string };
}

interface HostClient {
  readonly address: string;
  readonly pid: number;
  readonly floating: boolean;
  readonly workspace: { readonly id: number; readonly name: string };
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
  Math.max(
    0,
    ...monitors.filter((m) => !m.name.startsWith(SCREEN_OUTPUT)).map((m) => m.x + m.width),
  ) + UNCROSSABLE_GAP;

const PARKED_WORKSPACES = 1_000_000_000;

/**
 * The id the parked output's workspace is given, whatever the compositor first called it: far
 * past any workspace a key names, so going to workspace N opens N on the user's own monitor.
 */
export const parkedWorkspace = (pid: number): number => PARKED_WORKSPACES + pid;

/**
 * The monitor to give focus back to after each line of the compositor's event stream, when the
 * line says focus just landed on the parked output; `undefined` otherwise. `last` is the monitor
 * that had focus before, which every other focus event updates.
 */
export const focusToReturn = (
  line: string,
  output: string,
  last: { monitor: string | undefined },
): string | undefined => {
  const event = /^focusedmon>>([^,]+),/u.exec(line);
  if (event?.[1] === undefined) return undefined;
  if (event[1] === output) return last.monitor;
  if (!event[1].startsWith(SCREEN_OUTPUT)) last.monitor = event[1];
  return undefined;
};

const LEAKS_THE_SESSION = [
  "DISPLAY",
  "XAUTHORITY",
  "WAYLAND_SOCKET",
  "HYPRLAND_INSTANCE_SIGNATURE",
  "HYPRLAND_CMD",
  "SWAYSOCK",
  "NIRI_SOCKET",
  "I3SOCK",
  "DBUS_STARTER_ADDRESS",
  "DBUS_STARTER_BUS_TYPE",
  "DESKTOP_STARTUP_ID",
  "XDG_ACTIVATION_TOKEN",
];

/** Where one private screen's apps find their display, their session bus and their settings. */
export interface ScreenSession {
  readonly token: string;
  /** The apps' own runtime folder, which holds the display's socket and the bus. */
  readonly run: string;
  readonly display: string;
  readonly bus: string;
  readonly profile: string;
}

/**
 * The environment an app on the private screen starts in. It reaches the screen's own display,
 * session bus and runtime folder and has a home folder and settings folders of the screen's own, so it
 * finds no copy of itself running on the user's desktop to hand its window to. Everything that
 * names the user's display or compositor is left out.
 */
export const appEnvOf = (env: NodeJS.ProcessEnv, session: ScreenSession): NodeJS.ProcessEnv => {
  const next: NodeJS.ProcessEnv = {
    ...env,
    HOME: path.join(session.profile, "home"),
    XDG_RUNTIME_DIR: session.run,
    WAYLAND_DISPLAY: session.display,
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${session.bus}`,
    XDG_CONFIG_HOME: path.join(session.profile, "config"),
    XDG_CACHE_HOME: path.join(session.profile, "cache"),
    XDG_DATA_HOME: path.join(session.profile, "data"),
    XDG_STATE_HOME: path.join(session.profile, "state"),
    XDG_SESSION_TYPE: "wayland",
    [SCREEN_MARK]: session.token,
  };
  for (const name of LEAKS_THE_SESSION) delete next[name];
  return next;
};

/** The programs a private screen runs; each must be on the path. */
export const SCREEN_PROGRAMS = ["Hyprland", "hyprctl", "wayvnc", "grim", "dbus-daemon"] as const;

/** The first of `programs` that `env`'s path has no runnable file for; `undefined` when all are there. */
export const missingProgram = (
  env: NodeJS.ProcessEnv,
  programs: ReadonlyArray<string> = SCREEN_PROGRAMS,
): string | undefined => {
  const folders = (env["PATH"] ?? "").split(path.delimiter).filter((each) => each !== "");
  return programs.find(
    (program) =>
      !folders.some((folder) => {
        try {
          accessSync(path.join(folder, program), constants.X_OK);
          return true;
        } catch {
          return false;
        }
      }),
  );
};

/**
 * Starts `file`, and throws when it can't be run: a missing program is reported on the child as an
 * `error` event, which nothing may leave unheard.
 */
export const startChild = (
  file: string,
  args: ReadonlyArray<string>,
  options: SpawnOptions,
): ChildProcess => {
  const child = spawn(file, [...args], options);
  child.once("error", () => undefined);
  if (child.pid === undefined)
    throw new Error(`The private screen didn't start: \`${file}\` could not be run.`);
  return child;
};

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

/** A `cursorpos` reply as a point; `undefined` when it is none. */
export const pointOf = (reply: string): { x: number; y: number } | undefined => {
  const match = /^\s*(-?\d+),\s*(-?\d+)\s*$/u.exec(reply);
  return match === null ? undefined : { x: Number(match[1]), y: Number(match[2]) };
};

/** The pointer, the focused monitor and the middle of each monitor, where a moved pointer is put. */
export interface Seat {
  readonly cursor: string;
  readonly focused: string | undefined;
  readonly centres: ReadonlyArray<string>;
}

type SeatMonitor = HostMonitor & {
  readonly focused?: boolean;
  readonly y: number;
  readonly height: number;
  readonly scale?: number;
};

export const seatFrom = (cursor: string, monitors: ReadonlyArray<SeatMonitor>): Seat => ({
  cursor: cursor.trim(),
  focused: monitors.find((m) => m.focused === true)?.name,
  centres: monitors.map((m) => {
    const scale = m.scale ?? 1;
    return `${m.x + Math.floor(m.width / scale / 2)}, ${m.y + Math.floor(m.height / scale / 2)}`;
  }),
});

/**
 * What to dispatch after an output was removed so the user's pointer and focus are where they
 * were: Hyprland moves both when an output goes, and a session's own scripts may move them again a
 * moment later. Nothing when focus is where it was and the pointer is not in the middle of a
 * monitor (a pointer anywhere else was moved by the user, and is theirs), or when focus was on a
 * parked output to begin with.
 */
export const seatRestore = (before: Seat, now: Seat): ReadonlyArray<string> => {
  const point = pointOf(before.cursor);
  if (before.focused === undefined || before.focused.startsWith(SCREEN_OUTPUT)) return [];
  const steps: string[] = [];
  if (before.focused !== now.focused && /^[\w.-]+$/u.test(before.focused))
    steps.push(`hl.dsp.focus({ monitor = "${before.focused}" })`);
  const moved = before.cursor !== now.cursor && now.centres.includes(now.cursor);
  if (point !== undefined && (steps.length > 0 || moved))
    steps.push(`hl.dsp.cursor.move({ x = ${point.x}, y = ${point.y} })`);
  return steps;
};

const SETTLE_TRIES = 10;
const SETTLE_MS = 150;
const SETTLED_AFTER = 4;

const seatOfSync = (env: NodeJS.ProcessEnv): Seat | undefined => {
  const call = (...args: string[]) =>
    spawnSync("hyprctl", args, { env, timeout: HOST_CALL_MS, encoding: "utf8" }).stdout;
  try {
    return seatFrom(call("cursorpos"), parsed<SeatMonitor[]>(Buffer.from(call("-j", "monitors"))));
  } catch {
    return undefined;
  }
};

const pauseSync = (ms: number) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const SETTLE_AT_EXIT_MS = 2_000;

const removeOutputSync = (env: NodeJS.ProcessEnv, output: string): void => {
  const before = seatOfSync(env);
  spawnSync("hyprctl", ["output", "remove", output], { env, timeout: HOST_CALL_MS });
  if (before === undefined) return;
  const deadline = Date.now() + SETTLE_AT_EXIT_MS;
  for (
    let tries = 0, quiet = 0;
    tries < SETTLE_TRIES && quiet < SETTLED_AFTER && Date.now() < deadline;
    tries++
  ) {
    const now = seatOfSync(env);
    const steps = now === undefined ? [] : seatRestore(before, now);
    quiet = steps.length === 0 ? quiet + 1 : 0;
    for (const step of steps)
      spawnSync("hyprctl", ["dispatch", step], { env, timeout: HOST_CALL_MS });
    pauseSync(SETTLE_MS);
  }
};

const ended = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

const stopChild = async (child: ChildProcess | undefined) => {
  if (child?.pid === undefined || ended(child)) return;
  const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill("SIGTERM");
  await Promise.race([gone, sleep(2_000)]);
  if (!ended(child)) child.kill("SIGKILL");
};

/**
 * A private screen on Hyprland: a second compositor of its own, with its own seat and clipboard,
 * whose window is parked on a headless output of the user's compositor, on a workspace whose id
 * no workspace key names and past a gap the pointer can't cross. A key that cycles through
 * every workspace or monitor can still land there, so focus that lands on it is sent straight back
 * to the monitor it came from. Apps started on it get its display,
 * a session bus and runtime folder of its own, and their own settings folder (`appEnvOf`). Keys and
 * clicks go in through that compositor's own virtual input (`wayvnc`), never the user's seat, and
 * pictures come from it alone (`grim`). Every process it starts carries the screen's token, so
 * Stop, and the next start after a crash, end them by their own PIDs.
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
    const missing = missingProgram(env);
    if (missing !== undefined)
      return `A private screen needs \`${missing}\` installed on this machine.`;
    return undefined;
  };
  const host = (...args: string[]) => run("hyprctl", args, env, HOST_CALL_MS);
  const hostJson = async <T>(what: string): Promise<T> => parsed<T>(await host("-j", what));
  const evalLua = async (code: string) => {
    const reply = (await host("eval", code)).toString("utf8").trim();
    if (reply !== "ok")
      throw new Error(`Hyprland refused the screen's setup: ${reply.slice(0, 200)}`);
  };

  const seat = async (): Promise<Seat> =>
    seatFrom((await host("cursorpos")).toString("utf8"), await hostJson<SeatMonitor[]>("monitors"));
  const removeOutput = async (output: string) => {
    const before = await seat();
    await host("output", "remove", output);
    for (let tries = 0, quiet = 0; tries < SETTLE_TRIES && quiet < SETTLED_AFTER; tries++) {
      const steps = seatRestore(before, await seat());
      quiet = steps.length === 0 ? quiet + 1 : 0;
      for (const step of steps) await host("dispatch", step);
      await sleep(SETTLE_MS);
    }
  };

  const reap = async () => {
    if (unavailable() !== undefined) return;
    await reapStaleScreens(env, removeOutput);
  };

  const start = async (): Promise<LiveScreen> => {
    const why = unavailable();
    if (why !== undefined || runtimeDir === undefined) throw new Error(why);
    await reap().catch(() => undefined);
    const token = randomUUID();
    const output = `${SCREEN_OUTPUT}-${process.pid}`;
    const workspace = parkedWorkspace(process.pid);
    const dir = path.join(runtimeDir, `gram-screen-${process.pid}`);
    const appRun = path.join(dir, "run");
    const profile = path.join(profilesRoot(env), token);
    mkdirSync(appRun, { recursive: true, mode: 0o700 });
    mkdirSync(path.join(profile, "home"), { recursive: true, mode: 0o700 });
    const config = path.join(dir, "screen.lua");
    writeFileSync(config, SCREEN_CONFIG, { mode: 0o600 });
    const vncConfig = path.join(dir, "wayvnc.conf");
    writeFileSync(vncConfig, "", { mode: 0o600 });
    const marked = { ...env, [SCREEN_MARK]: token };
    let record: ScreenRecord = {
      token,
      server: { pid: process.pid, started: startedAt(process.pid) ?? "" },
      output,
      dir,
      profile,
    };
    writeRecord(runtimeDir, record);

    let parkedOutput = false;
    let compositor: ChildProcess | undefined;
    let vnc: ChildProcess | undefined;
    let input: RfbInput | undefined;
    let guard: net.Socket | undefined;
    let stopped = false;
    const endedListeners: Array<() => void> = [];

    const guardFocus = (monitors: ReadonlyArray<HostMonitor & { readonly focused?: boolean }>) => {
      const signature = env["HYPRLAND_INSTANCE_SIGNATURE"];
      if (signature === undefined || !plainSegment(signature)) return;
      const others = monitors.filter((m) => !m.name.startsWith(SCREEN_OUTPUT));
      const last = { monitor: others.find((m) => m.focused === true)?.name };
      const socket = net.createConnection(
        path.join(runtimeDir, "hypr", signature, ".socket2.sock"),
      );
      guard = socket;
      let pending = "";
      socket.on("error", () => undefined);
      socket.on("data", (chunk: Buffer) => {
        pending += chunk.toString("utf8");
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
          const back = focusToReturn(line, output, last);
          if (back !== undefined && /^[\w.-]+$/u.test(back))
            void host("dispatch", `hl.dsp.focus({ monitor = "${back}" })`).catch(() => undefined);
        }
      });
    };

    const atExit = () => {
      signalMarked(token, "SIGKILL");
      if (parkedOutput) removeOutputSync(env, output);
      removeScreenFolders(runtimeDir, record);
      removeRecord(runtimeDir, token);
    };
    process.once("exit", atExit);

    const cleanUp = async () => {
      if (stopped) return;
      stopped = true;
      input?.close();
      guard?.destroy();
      await endMarked(token, [compositor?.pid]);
      await stopChild(compositor);
      await endMarked(token);
      await evalLua(`hl.window_rule({ name = "${SCREEN_RULE}", enabled = false })`).catch(
        () => undefined,
      );
      if (parkedOutput) await removeOutput(output).catch(() => undefined);
      process.removeListener("exit", atExit);
      removeScreenFolders(runtimeDir, record);
      removeRecord(runtimeDir, token);
    };
    const endByItself = () => {
      if (stopped) return;
      void cleanUp().then(() => {
        for (const listener of endedListeners) listener();
      });
    };

    try {
      let monitors = await hostJson<HostMonitor[]>("monitors");
      if (!monitors.some((m) => m.name === output)) {
        await evalLua(
          `hl.monitor({ output = "${output}", mode = "${SCREEN_MODE.width}x${SCREEN_MODE.height}@60", position = "${parkedX(monitors)}x0", scale = 1 })`,
        );
        await host("output", "create", "headless", output);
      }
      parkedOutput = true;
      const parked = await until("its output didn't appear", async () => {
        monitors = await hostJson<HostMonitor[]>("monitors");
        return monitors.find((m) => m.name === output);
      });
      guardFocus(monitors);
      if (parked.activeWorkspace.id !== workspace)
        await host(
          "dispatch",
          `hl.dsp.workspace.change_id({ workspace = "${parked.activeWorkspace.id}", id = ${workspace} })`,
        );
      await until("its output didn't get a workspace of its own", async () =>
        (await hostJson<HostMonitor[]>("monitors")).some(
          (m) => m.name === output && m.activeWorkspace.id === workspace,
        )
          ? true
          : undefined,
      );
      await evalLua(
        `hl.window_rule({ name = "${SCREEN_RULE}", enabled = true, match = { class = "^aquamarine$" }, workspace = "${workspace} silent", no_initial_focus = true })`,
      );
      const position = parked.x;
      const open = async () => {
        const child = startChild("Hyprland", ["-c", config], {
          env: { ...marked, ...LEAVES_SESSION_ALONE },
          stdio: "ignore",
        });
        compositor = child;
        const found = await until("its compositor didn't come up", async () =>
          (await hostJson<HostInstance[]>("instances")).find((each) => each.pid === child.pid),
        );
        if (!plainSegment(found.instance) || !plainSegment(found.wl_socket))
          throw new Error("The private screen didn't start: its compositor gave no usable name.");
        record = { ...record, instance: found.instance };
        writeRecord(runtimeDir, record);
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
          if (compositor === child) endByItself();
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
          removeInstanceFolder(runtimeDir, record.instance);
          const { instance: _gone, ...rest } = record;
          record = rest;
          if (tries >= COMPOSITOR_TRIES) throw error;
        }
      }
      await evalLua(`hl.window_rule({ name = "${SCREEN_RULE}", enabled = false })`);

      const screenEnv: NodeJS.ProcessEnv = {
        ...marked,
        WAYLAND_DISPLAY: found.wl_socket,
        HYPRLAND_INSTANCE_SIGNATURE: found.instance,
      };
      delete screenEnv["DISPLAY"];
      symlinkSync(path.join(runtimeDir, found.wl_socket), path.join(appRun, found.wl_socket));
      const session: ScreenSession = {
        token,
        run: appRun,
        display: found.wl_socket,
        bus: path.join(appRun, "bus"),
        profile,
      };
      const appEnv = appEnvOf(env, session);
      const bus = startChild(
        "dbus-daemon",
        ["--session", "--nofork", "--nopidfile", `--address=unix:path=${session.bus}`],
        { env: appEnv, stdio: "ignore" },
      );
      bus.once("exit", endByItself);
      await until("its session bus didn't come up", async () =>
        existsSync(session.bus) ? true : undefined,
      );
      const vncSocket = path.join(dir, "vnc");
      vnc = startChild("wayvnc", ["-C", vncConfig, "-S", path.join(dir, "ctl"), "-u", vncSocket], {
        env: screenEnv,
        stdio: "ignore",
      });
      await until("its input didn't come up", async () =>
        existsSync(vncSocket) ? true : undefined,
      );
      const rfb = await until("its input didn't answer", () => connectRfbInput(vncSocket));
      input = rfb;
      vnc.once("exit", endByItself);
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
            env: appEnv,
            stdio: "ignore",
            detached: true,
          });
          app.once("error", () => undefined);
          app.unref();
        },
        stop: cleanUp,
        onEnded: (listener) => void endedListeners.push(listener),
      };
    } catch (error) {
      await cleanUp();
      throw error;
    }
  };

  return { unavailable, start, reap };
};
