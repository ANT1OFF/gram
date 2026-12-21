import { describe, expect, it } from "vitest";

import { distanceTo, stepAside, trackWindowDrop } from "./aside.ts";
import {
  idleSinceOf,
  isSurroundingsEvent,
  readActiveWindow,
  readQuiet,
  recordingIn,
  screencastOf,
  steadyIdle,
  visibleClasses,
} from "./surroundings.ts";
import { message, readEvents, readGlobal, string, uint } from "./wayland-idle.ts";

describe("readActiveWindow", () => {
  const active = {
    address: "0xabc",
    pid: 42,
    title: "Video",
    class: "mpv",
    at: [0, 0],
    size: [1920, 1080],
    floating: false,
    fullscreen: 2,
  };
  it("reads a focused fullscreen window", () => {
    expect(readActiveWindow(JSON.stringify(active))).toMatchObject({
      className: "mpv",
      fullscreen: true,
      floating: false,
      box: { x: 0, y: 0, width: 1920, height: 1080 },
    });
    expect(readActiveWindow(JSON.stringify({ ...active, fullscreen: 0 }))?.fullscreen).toBe(false);
  });
  it("keeps the companion visible over a maximized window and hides for true fullscreen", () => {
    expect(readActiveWindow(JSON.stringify({ ...active, fullscreen: 1 }))).toMatchObject({
      fullscreen: false,
      maximized: true,
    });
    expect(readActiveWindow(JSON.stringify({ ...active, fullscreen: true }))?.fullscreen).toBe(
      true,
    );
  });
  it("steps aside after a floating window moves and settles, but not after restore", () => {
    const dropped = trackWindowDrop();
    const observe = (x: number, fullscreen: number) =>
      dropped(
        readActiveWindow(JSON.stringify({ ...active, floating: true, fullscreen, at: [x, 0] })),
      );
    observe(100, 0);
    observe(0, 1);
    observe(100, 0);
    expect(observe(100, 0)).toBeUndefined();
    expect(observe(80, 0)).toBeUndefined();
    expect(observe(80, 0)?.box.x).toBe(80);
    expect(observe(80, 0)).toBeUndefined();
  });
  it("is nothing when nothing is focused or the answer is not JSON", () => {
    expect(readActiveWindow("{}")).toBeUndefined();
    expect(readActiveWindow("Invalid")).toBeUndefined();
  });
});

describe("visibleClasses", () => {
  const monitors = JSON.stringify([
    { activeWorkspace: { id: 1 }, specialWorkspace: { id: 0 } },
    { activeWorkspace: { id: 4 }, specialWorkspace: { id: -98 } },
  ]);
  it("lists the classes on shown workspaces only, mapped and unhidden", () => {
    const clients = JSON.stringify([
      { class: "Zoom", workspace: { id: 1 }, mapped: true },
      { class: "firefox", workspace: { id: 4 } },
      { class: "teams-for-linux", workspace: { id: 2 } },
      { class: "discord", workspace: { id: -98 } },
      { class: "slack", workspace: { id: 1 }, hidden: true },
      { class: "foot", workspace: { id: 1 }, mapped: false },
    ]);
    expect(visibleClasses(clients, monitors)).toEqual(["discord", "firefox", "zoom"]);
  });
  it("is empty for an answer it can't read", () => {
    expect(visibleClasses("nope", monitors)).toEqual([]);
  });
});

describe("Hyprland's event lines", () => {
  it("reads a screen share starting and stopping", () => {
    expect(screencastOf("screencast>>1,0")).toBe(true);
    expect(screencastOf("screencast>>0,1")).toBe(false);
    expect(screencastOf("activewindow>>a,b")).toBeUndefined();
  });
  it("looks again after focus, fullscreen and window changes, not after a title change", () => {
    expect(isSurroundingsEvent("fullscreen>>1")).toBe(true);
    expect(isSurroundingsEvent("pin>>abc,1")).toBe(true);
    expect(isSurroundingsEvent("activewindowv2>>0xabc")).toBe(true);
    expect(isSurroundingsEvent("closewindow>>0xabc")).toBe(true);
    expect(isSurroundingsEvent("windowtitle>>0xabc")).toBe(false);
  });
});

const monitor = (why: unknown) => JSON.stringify([{ name: "DP-1", directScanoutBlockedBy: why }]);

describe("recordingIn", () => {
  it("sees a share copying any output from Hyprland's monitors, and nothing from older versions", () => {
    expect(recordingIn(monitor(["WINDOWED", "RECORD", "CANDIDATE"]))).toBe(true);
    expect(recordingIn(monitor("WINDOWED, RECORD"))).toBe(true);
    expect(recordingIn(monitor(["WINDOWED", "CANDIDATE"]))).toBe(false);
    expect(recordingIn(JSON.stringify([{ name: "DP-1" }]))).toBe(false);
    expect(recordingIn("not json")).toBeUndefined();
    expect(recordingIn(JSON.stringify({ error: "unknown request" }))).toBeUndefined();
  });
});

describe("idle", () => {
  it("starts when idle reaches the wait and keeps the time it began across polls", () => {
    expect(idleSinceOf(599_000, 1_000_000, 600_000)).toBeUndefined();
    expect(idleSinceOf(600_000, 1_000_000, 600_000)).toBe(400_000);
    expect(steadyIdle(400_000, 401_000, 10_000)).toBe(400_000);
    expect(steadyIdle(400_000, undefined, 10_000)).toBeUndefined();
    expect(steadyIdle(400_000, 900_000, 10_000)).toBe(900_000);
  });
});

describe("readQuiet", () => {
  it("takes a well-formed report and refuses the rest", () => {
    expect(readQuiet({ dnd: 5, waiting: 2 })).toEqual({ dnd: 5, waiting: 2 });
    expect(readQuiet({ dnd: "off", waiting: 0 })).toEqual({ dnd: "off", waiting: 0 });
    expect(readQuiet({ waiting: 0 })).toEqual({ dnd: undefined, waiting: 0 });
    expect(readQuiet({ dnd: "always", waiting: 0 })).toBeUndefined();
    expect(readQuiet({ dnd: 5, waiting: -1 })).toBeUndefined();
    expect(readQuiet(null)).toBeUndefined();
  });
});

describe("stepAside", () => {
  const area = { x: 0, y: 0, width: 1920, height: 1080 };
  const icon = { x: 1840, y: 996, width: 64, height: 64 };
  it("moves just above a window dropped on the bottom-right icon", () => {
    const window = { x: 1200, y: 700, width: 700, height: 380 };
    expect(stepAside(icon, window, area)).toEqual({ ...icon, y: 700 - 64 - 8 });
  });
  it("stays when the window doesn't cover it, and gives up when nothing beside it fits", () => {
    expect(stepAside(icon, { x: 0, y: 0, width: 100, height: 100 }, area)).toBeUndefined();
    expect(stepAside(icon, area, area)).toBeUndefined();
  });
  it("measures the pointer's distance from the icon, 0 over it", () => {
    expect(distanceTo({ x: 1850, y: 1000 }, icon)).toBe(0);
    expect(distanceTo({ x: 1800, y: 996 }, icon)).toBe(40);
  });
});

describe("the ext-idle-notify wire format", () => {
  it("writes a request with its size and opcode, strings padded to four bytes", () => {
    const request = message(4, 1, Buffer.concat([uint(6), uint(600_000), uint(5)]));
    expect(request.readUInt32LE(0)).toBe(4);
    expect(request.readUInt32LE(4)).toBe((20 << 16) | 1);
    expect(string("wl_seat")).toEqual(Buffer.from([8, 0, 0, 0, ...Buffer.from("wl_seat"), 0]));
    expect(string("abcd").length).toBe(4 + 8);
  });
  it("reads whole events and keeps a partial one for later", () => {
    const global = message(2, 0, Buffer.concat([uint(7), string("ext_idle_notifier_v1"), uint(2)]));
    const idled = message(6, 0);
    const both = Buffer.concat([global, idled]);
    const first = readEvents(both.subarray(0, both.length - 3));
    expect(first.events).toHaveLength(1);
    expect(readGlobal(first.events[0]!.body)).toEqual({
      name: 7,
      iface: "ext_idle_notifier_v1",
      version: 2,
    });
    const rest = readEvents(Buffer.concat([first.rest, both.subarray(both.length - 3)]));
    expect(rest.events.map((event) => [event.object, event.opcode])).toEqual([[6, 0]]);
  });
});
