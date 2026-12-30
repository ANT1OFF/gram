import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  appEnvOf,
  focusToReturn,
  hyprlandScreenDriver,
  missingProgram,
  parkedWorkspace,
  seatRestore,
  startChild,
} from "./private-screen.ts";
import {
  markedPids,
  profilesRoot,
  reapStaleScreens,
  SCREEN_MARK,
  startedAt,
  writeRecord,
  type ScreenRecord,
} from "./screen-reaper.ts";

const linux = process.platform === "linux";

const world = () => {
  const root = mkdtempSync(path.join(tmpdir(), "screen-reaper-"));
  const env = { XDG_RUNTIME_DIR: path.join(root, "run"), XDG_CACHE_HOME: path.join(root, "cache") };
  const token = randomUUID();
  const record: ScreenRecord = {
    token,
    server: { pid: 999_999_999, started: "1" },
    output: "GRAM-SCREEN-42",
    dir: path.join(env.XDG_RUNTIME_DIR, "gram-screen-42"),
    profile: path.join(profilesRoot(env), token),
    instance: "abc_123",
  };
  const instanceDir = path.join(env.XDG_RUNTIME_DIR, "hypr", "abc_123");
  for (const dir of [record.dir, record.profile, instanceDir]) mkdirSync(dir, { recursive: true });
  return { root, env, token, record, instanceDir };
};

describe("an app on the private screen", () => {
  it("gets the screen's own display, bus, runtime and settings, and nothing naming the user's", () => {
    const env = appEnvOf(
      {
        HOME: "/home/someone",
        PATH: "/usr/bin",
        DISPLAY: ":0",
        WAYLAND_DISPLAY: "wayland-1",
        XDG_RUNTIME_DIR: "/run/user/1000",
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
        HYPRLAND_INSTANCE_SIGNATURE: "users",
        XDG_CONFIG_HOME: "/home/someone/.config",
        XDG_ACTIVATION_TOKEN: "t",
      },
      { token: "tok", run: "/s/run", display: "wayland-9", bus: "/s/run/bus", profile: "/p/tok" },
    );
    expect(env).toMatchObject({
      HOME: "/p/tok/home",
      XDG_RUNTIME_DIR: "/s/run",
      WAYLAND_DISPLAY: "wayland-9",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/s/run/bus",
      XDG_CONFIG_HOME: "/p/tok/config",
      XDG_CACHE_HOME: "/p/tok/cache",
      XDG_DATA_HOME: "/p/tok/data",
      [SCREEN_MARK]: "tok",
    });
    for (const name of ["DISPLAY", "HYPRLAND_INSTANCE_SIGNATURE", "XDG_ACTIVATION_TOKEN"])
      expect(env[name]).toBeUndefined();
    expect(JSON.stringify(env)).not.toContain("/run/user/1000");
    expect(JSON.stringify(env)).not.toContain("/home/someone");
  });

  it.runIf(linux)(
    "fails to start, and keeps the server alive, when a program it needs is missing",
    async () => {
      const empty = mkdtempSync(path.join(tmpdir(), "no-programs-"));
      const env = {
        PATH: empty,
        XDG_RUNTIME_DIR: empty,
        WAYLAND_DISPLAY: "wayland-9",
        HYPRLAND_INSTANCE_SIGNATURE: "none",
      };
      expect(missingProgram(env)).toBe("Hyprland");
      expect(missingProgram({ PATH: process.env["PATH"] }, ["sh"])).toBeUndefined();
      const driver = hyprlandScreenDriver(env);
      expect(driver.unavailable()).toContain("Hyprland");
      await expect(driver.start()).rejects.toThrow("Hyprland");
      expect(() => startChild("gram-no-such-program", [], { env, stdio: "ignore" })).toThrow(
        "could not be run",
      );
      await new Promise((resolve) => setImmediate(resolve));
    },
  );

  it("is parked on a workspace whose id no workspace key names", () => {
    expect(parkedWorkspace(42)).toBeGreaterThan(1_000_000);
    expect(parkedWorkspace(42)).not.toBe(parkedWorkspace(43));
  });

  it("puts the user's pointer and focus back after its output is removed, and leaves a pointer the user moved", () => {
    const centres = ["1920, 1080", "9152, 540"];
    const before = { cursor: "1710, 986", focused: "HDMI-A-1", centres };
    expect(seatRestore(before, before)).toEqual([]);
    expect(seatRestore(before, { ...before, cursor: "1920, 1080" })).toEqual([
      "hl.dsp.cursor.move({ x = 1710, y = 986 })",
    ]);
    expect(seatRestore(before, { ...before, cursor: "1750, 990" })).toEqual([]);
    expect(seatRestore(before, { ...before, focused: "HEADLESS-1" })).toEqual([
      'hl.dsp.focus({ monitor = "HDMI-A-1" })',
      "hl.dsp.cursor.move({ x = 1710, y = 986 })",
    ]);
    expect(
      seatRestore({ ...before, focused: "GRAM-SCREEN-42" }, { ...before, focused: "A" }),
    ).toEqual([]);
  });

  it("has focus that lands on its output sent back to the monitor it came from", () => {
    const last = { monitor: "HDMI-A-1" as string | undefined };
    const read = (line: string) => focusToReturn(line, "GRAM-SCREEN-42", last);
    expect(read("workspace>>3")).toBeUndefined();
    expect(read("focusedmon>>DP-2,4")).toBeUndefined();
    expect(read("focusedmon>>GRAM-SCREEN-42,gram-screen-42")).toBe("DP-2");
    expect(read("focusedmon>>GRAM-SCREEN-7,gram-screen-7")).toBeUndefined();
    expect(read("focusedmon>>GRAM-SCREEN-42,gram-screen-42")).toBe("DP-2");
  });
});

describe.runIf(linux)("what a dead server left behind", () => {
  it("ends the screen's processes by PID, wherever they went, with its output and folders", async () => {
    const { env, token, record, instanceDir } = world();
    writeRecord(env.XDG_RUNTIME_DIR, record);
    const stray = spawn("sh", ["-c", "setsid sleep 60 & sleep 60"], {
      env: { PATH: process.env["PATH"], [SCREEN_MARK]: token },
      stdio: "ignore",
      detached: true,
    });
    const bystander = spawn("sleep", ["60"], {
      env: { PATH: process.env["PATH"], [SCREEN_MARK]: randomUUID() },
      stdio: "ignore",
    });
    try {
      // Both sleeps, not a shell or `setsid` about to become one: a process has no environment to
      // be found by while it changes programs, and one started after the look is missed.
      await vi.waitFor(
        () =>
          expect(
            markedPids(token).filter(
              (pid) => readFileSync(`/proc/${pid}/comm`, "utf8").trim() === "sleep",
            ),
          ).toHaveLength(2),
        10_000,
      );
      const removed: string[] = [];
      expect(await reapStaleScreens(env, async (output) => void removed.push(output))).toEqual([
        token,
      ]);
      await vi.waitFor(() => expect(markedPids(token)).toEqual([]));
      expect(removed).toEqual(["GRAM-SCREEN-42"]);
      expect([record.dir, record.profile, instanceDir].map((dir) => existsSync(dir))).toEqual([
        false,
        false,
        false,
      ]);
      expect(bystander.exitCode ?? bystander.signalCode).toBeNull();
    } finally {
      bystander.kill("SIGKILL");
      stray.kill("SIGKILL");
    }
  });

  it("removes a settings folder no record names, and keeps a live screen's", async () => {
    const { env, record } = world();
    const orphan = path.join(profilesRoot(env), randomUUID());
    const other = path.join(profilesRoot(env), "not-a-screen");
    mkdirSync(orphan, { recursive: true });
    mkdirSync(other, { recursive: true });
    writeRecord(env.XDG_RUNTIME_DIR, {
      ...record,
      server: { pid: process.pid, started: startedAt(process.pid) ?? "" },
    });
    await reapStaleScreens(env, async () => {});
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(record.profile)).toBe(true);
  });

  it("leaves a running server's screen alone", async () => {
    const { env, record } = world();
    writeRecord(env.XDG_RUNTIME_DIR, {
      ...record,
      server: { pid: process.pid, started: startedAt(process.pid) ?? "" },
    });
    expect(await reapStaleScreens(env, async () => {})).toEqual([]);
    expect(existsSync(record.dir)).toBe(true);
  });

  it("ignores a record that names a folder outside the ones screens use", async () => {
    const { root, env, token, record } = world();
    const precious = path.join(root, "precious");
    mkdirSync(precious);
    mkdirSync(path.join(env.XDG_RUNTIME_DIR, "gram-screens"), { recursive: true });
    for (const bad of [
      { ...record, dir: precious },
      { ...record, profile: precious },
      { ...record, instance: ".." },
      { ...record, output: "HDMI-A-1" },
    ]) {
      writeFileSync(
        path.join(env.XDG_RUNTIME_DIR, "gram-screens", `${token}.json`),
        JSON.stringify(bad),
      );
      expect(await reapStaleScreens(env, async () => {})).toEqual([]);
    }
    expect(existsSync(precious)).toBe(true);
    expect(existsSync(path.join(env.XDG_RUNTIME_DIR, "hypr"))).toBe(true);
  });
});
