import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  areaFor,
  companionDispatches,
  dispatched,
  hyprlandSocket,
  keepPromptAbove,
  liftPrompt,
  raiseIfCovered,
  readActiveAddress,
  readClients,
  readCompanionEvent,
  readCursor,
  readWorkAreas,
  tiledAppWindows,
} from "./hyprland.ts";

const monitors = JSON.stringify([
  {
    name: "HDMI-A-1",
    x: 0,
    y: 0,
    width: 3840,
    height: 2160,
    scale: 1,
    reserved: [0, 30, 0, 0],
  },
  {
    name: "DP-1",
    x: 3840,
    y: 0,
    width: 2880,
    height: 1800,
    scale: 1.5,
    reserved: [0, 0, 0, 0],
  },
]);

describe("readWorkAreas", () => {
  it("takes reserved bars off and works in layout pixels on a scaled monitor", () => {
    expect(readWorkAreas(monitors)).toEqual([
      { x: 0, y: 30, width: 3840, height: 2130 },
      { x: 3840, y: 0, width: 1920, height: 1200 },
    ]);
  });
});

describe("areaFor", () => {
  it("picks the monitor holding most of the window, and a monitor when it is on none", () => {
    const areas = readWorkAreas(monitors);
    expect(areaFor({ x: 4000, y: 100, width: 64, height: 64 }, areas)).toEqual(areas[1]);
    expect(areaFor({ x: -9000, y: -9000, width: 64, height: 64 }, areas)).toEqual(areas[0]);
    expect(areaFor({ x: -500, y: 100, width: 64, height: 64 }, areas.toReversed())).toEqual(
      areas[0],
    );
  });
});

describe("readClients", () => {
  it("keeps only well-formed clients", () => {
    const json = JSON.stringify([
      {
        address: "0x1",
        pid: 7,
        title: "Gram companion",
        at: [10, 20],
        size: [64, 64],
      },
      { address: "0x2", pid: 7, title: "Gram" },
    ]);
    expect(readClients(json)).toEqual([
      {
        address: "0x1",
        pid: 7,
        title: "Gram companion",
        at: [10, 20],
        size: [64, 64],
      },
    ]);
  });
});

describe("hyprlandSocket", () => {
  it("is the session's request socket, and none outside Hyprland", () => {
    expect(
      hyprlandSocket({
        HYPRLAND_INSTANCE_SIGNATURE: "abc",
        XDG_RUNTIME_DIR: "/run/user/1",
      }),
    ).toBe("/run/user/1/hypr/abc/.socket.sock");
    expect(hyprlandSocket({ XDG_RUNTIME_DIR: "/run/user/1" })).toBeUndefined();
  });
});

describe("readCursor", () => {
  it("reads the pointer, and nothing from an answer that isn't one", () => {
    expect(readCursor('{"x": 3693, "y": 157}')).toEqual({ x: 3693, y: 157 });
    expect(readCursor('"unknown request"')).toBeUndefined();
  });
});

const client = (address: string, pid: number, title: string, floating: boolean, mapped = true) => ({
  address,
  pid,
  title,
  at: [0, 0],
  size: [800, 600],
  floating,
  mapped,
});

describe("raiseIfCovered", () => {
  const title = "Gram companion";
  const icon = { ...client("0x1", 7, title, true), pinned: true, visible: true };
  const cover = { ...client("0x2", 9, "Cover", true), pinned: true, visible: true };
  const raise = (...clients: unknown[]) =>
    raiseIfCovered(readClients(JSON.stringify(clients)), 7, title);

  it("raises only the companion when another pin covers it, leaving keyboard focus alone", () => {
    expect(raise(icon, cover)).toBe(
      'dispatch hl.dsp.window.alter_zorder({ mode = "top", window = "address:0x1" })',
    );
    expect(raise(cover, icon)).toBeUndefined();
    expect(raise(icon, { ...cover, pinned: false })).toBeUndefined();
    expect(raise(icon, { ...cover, at: [800, 0] })).toBeUndefined();
    expect(raise(icon, { ...cover, visible: false })).toBeUndefined();
    expect(raise({ ...icon, mapped: false }, cover)).toBeUndefined();
    expect(raise({ ...icon, pid: 8 }, cover)).toBeUndefined();
  });
});

describe("liftPrompt", () => {
  const title = "Open external link?";
  const prompt = { ...client("0x3", 7, title, true), at: [1369, 784], size: [335, 160] };
  const app = { ...client("0x1", 7, "Gram", true), size: [3035, 1728], visible: true };
  const lift = (...clients: unknown[]) =>
    liftPrompt(readClients(JSON.stringify(clients)), 7, title);

  it("lifts a link prompt its own app window covers, without moving focus", () => {
    expect(lift(prompt, app)).toBe(
      'dispatch hl.dsp.window.alter_zorder({ mode = "top", window = "address:0x3" })',
    );
  });

  it("leaves the prompt alone when it is already on top or nothing of ours covers it", () => {
    expect(lift(app, prompt)).toBeUndefined();
    expect(lift(prompt, { ...app, at: [2000, 0], size: [800, 600] })).toBeUndefined();
    expect(lift(prompt, { ...app, pid: 9 })).toBeUndefined();
    expect(lift(prompt, { ...app, pinned: true })).toBeUndefined();
    expect(lift(prompt, { ...app, visible: false })).toBeUndefined();
    expect(lift({ ...prompt, mapped: false }, app)).toBeUndefined();
    expect(lift({ ...prompt, title: "Gram" }, app)).toBeUndefined();
  });
});

describe("keepPromptAbove", () => {
  const title = "Open external link?";
  const prompt = { ...client("0x3", 7, title, true), at: [1369, 784], size: [335, 160] };
  const app = { ...client("0x1", 7, "Gram", true), size: [3035, 1728] };
  const lifted = 'dispatch hl.dsp.window.alter_zorder({ mode = "top", window = "address:0x3" })';

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("lifts the prompt back on top once its parent is clicked over it, until it is answered", async () => {
    let stack = [app, prompt];
    const sent: string[] = [];
    const request = (_socket: string, command: string) => {
      sent.push(command);
      if (command === lifted) stack = [app, prompt];
      return Promise.resolve(command === "j/clients" ? JSON.stringify(stack) : "ok");
    };
    const stop = keepPromptAbove(title, "/run/hypr/sock", request, 7, 200);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent).toEqual(["j/clients"]);

    stack = [prompt, app];
    await vi.advanceTimersByTimeAsync(200);
    expect(sent.slice(1)).toEqual(["j/clients", lifted]);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent.slice(3)).toEqual(["j/clients"]);

    stop();
    stack = [prompt, app];
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toHaveLength(4);
  });

  it("asks one thing at a time, and shrugs off a compositor that doesn't answer", async () => {
    let calls = 0;
    const stop = keepPromptAbove(
      title,
      "/run/hypr/sock",
      () => {
        calls += 1;
        return calls === 1 ? new Promise<string>(() => undefined) : Promise.reject(new Error("x"));
      },
      7,
      200,
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(1);
    stop();
  });

  it("does nothing outside Hyprland", async () => {
    const request = vi.fn(() => Promise.resolve("[]"));
    const stop = keepPromptAbove(title, undefined, request, 7, 200);
    await vi.advanceTimersByTimeAsync(1000);
    expect(request).not.toHaveBeenCalled();
    stop();
  });
});

describe("tiledAppWindows", () => {
  it("waits until one of the app's own windows shows, leaving the companion and other apps out", () => {
    const clients = readClients(
      JSON.stringify([
        client("0x1", 7, "Gram companion", true),
        client("0x2", 9, "Editor", false),
        client("0x3", 7, "Gram", false, false),
      ]),
    );
    expect(tiledAppWindows(clients, 7, "Gram companion")).toBeUndefined();
  });

  it("names only the app's windows the compositor tiled", () => {
    const clients = readClients(
      JSON.stringify([
        client("0x1", 7, "Gram companion", false),
        client("0x2", 7, "Gram", false),
        client("0x3", 7, "Gram · settings", true),
        client("0x4", 9, "Editor", false),
      ]),
    );
    expect(tiledAppWindows(clients, 7, "Gram companion")).toEqual(["0x2"]);
  });
});

describe("dispatched", () => {
  it("takes only Hyprland's ok as done, so a refused dispatch falls back to Electron", () => {
    expect(dispatched("ok\n")).toBe(true);
    expect(dispatched("Invalid dispatcher")).toBe(false);
    expect(dispatched("")).toBe(false);
  });
});

describe("companionDispatches", () => {
  it("strips Hyprland's frame and focus from the companion's window and pins it, by its address only", () => {
    const commands = companionDispatches("0xabc");
    for (const prop of [
      "border_size",
      "rounding",
      "no_shadow",
      "no_blur",
      "no_dim",
      "focus_on_activate",
      "no_follow_mouse",
    ])
      expect(commands.some((command) => command.includes(`prop = "${prop}"`))).toBe(true);
    expect(commands.at(-1)).toContain('pin({ action = "enable"');
    expect(commands.every((command) => command.includes('window = "address:0xabc"'))).toBe(true);
  });
});

describe("companion keys from Hyprland", () => {
  it("reads a bind's custom event as a companion command", () => {
    expect(readCompanionEvent("custom>>gram-companion:summon")).toBe("summon");
    expect(readCompanionEvent("custom>>gram-companion:talk-start")).toBe("talk-start");
    expect(readCompanionEvent("custom>>gram-companion:talk-stop\r")).toBe("talk-stop");
  });

  it("ignores other events and commands it doesn't know", () => {
    expect(readCompanionEvent("custom>>gram-companion:quit")).toBeUndefined();
    expect(readCompanionEvent("custom>>other:summon")).toBeUndefined();
    expect(readCompanionEvent("activewindow>>gram-companion:summon")).toBeUndefined();
    expect(readCompanionEvent("monitoradded>>DP-1")).toBeUndefined();
  });

  it("reads the focused window's address, and only a real one", () => {
    expect(readActiveAddress('{"address":"0x55d1c0a3e2f0","title":"x"}')).toBe("0x55d1c0a3e2f0");
    expect(readActiveAddress("{}")).toBeUndefined();
    expect(readActiveAddress('{"address":"0x1\\" ; dispatch exit"}')).toBeUndefined();
    expect(readActiveAddress("not json")).toBeUndefined();
  });
});
