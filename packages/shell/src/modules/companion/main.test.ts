/* oxlint-disable anti-slop/no-module-mocking -- Electron runs only inside its own binary, so the test stands in for it */
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const windows: object[] = [];
const AREA = { x: 0, y: 0, width: 1920, height: 1080 };
vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => windows, getFocusedWindow: () => null },
  app: { on: () => undefined },
  screen: {
    getPrimaryDisplay: () => ({ workArea: AREA }),
    getAllDisplays: () => [{ workArea: AREA }],
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
  },
}));

const { installCompanion, scaled } = await import("./main.ts");
const { Channels } = await import("../../channels.ts");

const appWindow = () => {
  let visible = true;
  return {
    webContents: { isDestroyed: () => false, send: vi.fn() },
    isDestroyed: () => false,
    isVisible: () => visible,
    hide: () => {
      visible = false;
    },
    show: () => {
      visible = true;
    },
    focus: () => undefined,
    isMinimized: () => false,
    restore: () => undefined,
    isResizable: () => true,
    setResizable: () => undefined,
    shown: () => visible,
  };
};

const companionWindow = () => {
  const events = new EventEmitter();
  let bounds = { x: 100, y: 100, width: 64, height: 64 };
  let destroyed = false;
  return {
    webContents: Object.assign(new EventEmitter(), {
      isDestroyed: () => destroyed,
      getZoomFactor: () => 1.2,
      send: vi.fn(),
    }),
    once: (name: string, listener: () => void) => events.once(name, listener),
    emit: (name: string) => events.emit(name),
    isDestroyed: () => destroyed,
    showInactive: () => undefined,
    setResizable: vi.fn(),
    getBounds: () => bounds,
    getSize: () => [bounds.width, bounds.height],
    isVisible: () => !destroyed,
    show: () => undefined,
    hide: () => undefined,
    setBounds: vi.fn((next: typeof bounds) => {
      bounds = next;
    }),
    setPosition: () => undefined,
    close: () => {
      destroyed = true;
      events.emit("closed");
    },
    destroy: () => {
      destroyed = true;
      events.emit("closed");
    },
  };
};

const setUp = (fresh = false, onWorkspaces?: (list: unknown) => void) => {
  const on = new Map<string, (event: { sender: object }, arg: unknown) => void>();
  const handle = new Map<string, (arg: unknown, event: { sender: object }) => unknown>();
  const ipc = {
    on: (channel: string, handler: (event: never, arg: unknown) => void) =>
      on.set(channel, handler as never),
    handle: (channel: string, handler: (arg: unknown, event: never) => unknown) =>
      handle.set(channel, handler as never),
  };
  const companion = companionWindow();
  const created: ReturnType<typeof companionWindow>[] = [];
  const companionApi = installCompanion(ipc, {
    create: () => {
      const next = fresh && created.length > 0 ? companionWindow() : companion;
      created.push(next);
      return next as never;
    },
    storePath: join(mkdtempSync(join(tmpdir(), "gram-companion-")), "companion.json"),
    title: "Gram companion",
    ...(onWorkspaces === undefined ? {} : { onWorkspaces }),
  });
  return { on, handle, companion, companionApi, created };
};

describe("installCompanion", () => {
  beforeEach(() => {
    windows.length = 0;
    delete process.env["HYPRLAND_INSTANCE_SIGNATURE"];
  });

  it("keeps handing commands to the page across its route changes, not across a reload", async () => {
    const { handle, companion, companionApi } = setUp();
    companionApi.open();
    companion.emit("ready-to-show");
    const own = { sender: companion.webContents };
    const navigate = (isSameDocument: boolean) => {
      companion.webContents.emit("did-start-loading");
      companion.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument });
    };
    expect(await handle.get(Channels.companionCommandPending)?.(undefined, own)).toBeUndefined();

    navigate(true);
    companionApi.command("summon");
    expect(companion.webContents.send).toHaveBeenCalledWith(Channels.companionCommand, "summon");

    companion.webContents.send.mockClear();
    navigate(false);
    companionApi.command("summon");
    expect(companion.webContents.send).not.toHaveBeenCalled();
    expect(await handle.get(Channels.companionCommandPending)?.(undefined, own)).toBe("summon");
  });

  it("sizes and moves the window only for the companion's own page", async () => {
    const { on, handle, companion, companionApi } = setUp();
    companionApi.open();
    companion.emit("ready-to-show");
    await vi.waitFor(() => expect(companion.setBounds).toHaveBeenCalled());
    companion.setBounds.mockClear();

    const stranger = { sender: {} };
    on.get(Channels.companionFit)?.(stranger, { width: 400, height: 300, corner: "top-left" });
    await handle.get(Channels.companionMoveBy)?.({ dx: 50, dy: 0 }, stranger);
    expect(companion.setBounds).not.toHaveBeenCalled();

    const own = { sender: companion.webContents };
    on.get(Channels.companionFit)?.(own, { width: 400, height: 300, corner: "top-left" });
    await vi.waitFor(() =>
      expect(companion.setBounds).toHaveBeenCalledWith(
        expect.objectContaining({ width: 480, height: 360 }),
      ),
    );
    expect(companion.setBounds).toHaveBeenCalledTimes(1);
  });

  it("opens beside the app's windows, and only its own page brings the app forward", async () => {
    const main = appWindow();
    windows.push(main);
    const { handle, companion, companionApi } = setUp();
    companionApi.open();
    companion.emit("ready-to-show");
    expect(main.shown()).toBe(true);

    main.hide();
    await handle.get(Channels.companionShowApp)?.("t-1", { sender: {} });
    expect(main.shown()).toBe(false);
    expect(main.webContents.send).not.toHaveBeenCalledWith(Channels.companionOpenThread, "t-1");

    await handle.get(Channels.companionShowApp)?.("t-1", { sender: companion.webContents });
    expect(main.shown()).toBe(true);
    expect(main.webContents.send).toHaveBeenCalledWith(Channels.companionOpenThread, "t-1");
  });

  it("lists only its own page's workspaces in the tray, and sends a tray pick to that page", () => {
    const listed: unknown[] = [];
    const { on, companion, companionApi } = setUp(false, (list) => listed.push(list));
    companionApi.open();
    const list = { workspaces: [{ id: "ws-1", name: "gram" }], current: "ws-1" };
    on.get(Channels.companionWorkspaces)?.({ sender: {} }, list);
    expect(listed).toEqual([]);
    on.get(Channels.companionWorkspaces)?.({ sender: companion.webContents }, list);
    expect(listed).toEqual([list]);

    companionApi.pickWorkspace("ws-1");
    expect(companion.webContents.send).toHaveBeenCalledWith(
      Channels.companionPickWorkspace,
      "ws-1",
    );
  });

  it("closing the companion leaves the app's windows and tells their pages", async () => {
    const main = appWindow();
    windows.push(main);
    const { companion, companionApi } = setUp();
    companionApi.open();
    companion.emit("ready-to-show");
    await companionApi.close();
    expect(main.shown()).toBe(true);
    expect(main.webContents.send).toHaveBeenCalledWith(Channels.companionClosed);
  });
});

/** A stand-in for Hyprland's request socket holding one companion window, recording dispatches. */
const fakeHyprland = async (title: string) => {
  const runtime = mkdtempSync(join(tmpdir(), "gh-"));
  mkdirSync(join(runtime, "hypr", "test"), { recursive: true });
  const window = { at: [100, 100], size: [64, 64], monitor: 0 };
  const limits = { min: [1, 1], max: [Infinity, Infinity] };
  const places: number[][] = [];
  const clamp = (size: readonly number[]): [number, number] => [
    Math.min(Math.max(size[0] ?? 0, limits.min[0] ?? 1), limits.max[0] ?? Infinity),
    Math.min(Math.max(size[1] ?? 0, limits.min[1] ?? 1), limits.max[1] ?? Infinity),
  ];
  const place = (size: readonly number[]) => {
    const next = clamp(size);
    if (next[0] === size[0] && next[1] === size[1]) return;
    window.at = [
      (window.at[0] ?? 0) + ((size[0] ?? 0) - next[0]) / 2,
      (window.at[1] ?? 0) + ((size[1] ?? 0) - next[1]) / 2,
    ];
    window.size = next;
  };
  const dispatches: string[] = [];
  const reads = { clients: 0 };
  const cursor = { x: 0, y: 0 };
  const monitor = { x: 0, y: 0, width: 1920, height: 1080, scale: 1 };
  const monitors = [monitor];
  const answer = (command: string): string => {
    if (command === "j/clients") reads.clients += 1;
    if (command === "j/clients")
      return JSON.stringify([{ address: "0xc", pid: process.pid, title, ...window }]);
    if (command === "j/monitors") return JSON.stringify(monitors);
    if (command === "j/cursorpos") return JSON.stringify(cursor);
    if (command.startsWith("[[BATCH]]"))
      return command.slice(9).split(";").map(answer).join("\n\n\n");
    dispatches.push(command);
    const limit = /prop = "(min|max)_size", value = "(\d+) (\d+)"/.exec(command);
    if (limit !== null) {
      limits[limit[1] === "min" ? "min" : "max"] = [Number(limit[2]), Number(limit[3])];
      place(window.size);
    }
    const resize = /window\.resize\(\{ x = (\d+), y = (\d+)/.exec(command);
    if (resize !== null) {
      const [width, height] = clamp([Number(resize[1]), Number(resize[2])]);
      window.at = [
        (window.at[0] ?? 0) - (width - (window.size[0] ?? 0)) / 2,
        (window.at[1] ?? 0) - (height - (window.size[1] ?? 0)) / 2,
      ];
      window.size = [width, height];
    }
    const move = /window\.move\(\{ x = (\d+), y = (\d+)/.exec(command);
    if (move !== null) window.at = [Number(move[1]), Number(move[2])];
    return "ok";
  };
  const server = createServer((socket) => {
    let command = "";
    socket.on("data", (chunk) => (command += String(chunk)));
    socket.on("end", () => {
      const reply = answer(command);
      places.push([...window.at]);
      socket.end(reply);
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(join(runtime, "hypr", "test", ".socket.sock"), resolve),
  );
  const listeners: Socket[] = [];
  const events = createServer((socket) => listeners.push(socket));
  await new Promise<void>((resolve) =>
    events.listen(join(runtime, "hypr", "test", ".socket2.sock"), resolve),
  );
  const env = { ...process.env };
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "linux" });
  Object.assign(process.env, {
    XDG_SESSION_TYPE: "wayland",
    HYPRLAND_INSTANCE_SIGNATURE: "test",
    XDG_RUNTIME_DIR: runtime,
  });
  return {
    window,
    dispatches,
    monitor,
    monitors,
    cursor,
    reads,
    places,
    listening: () => listeners.length,
    emit: (line: string) => {
      for (const socket of listeners) socket.write(`${line}\n`);
    },
    close: () => {
      process.env = env;
      if (platform !== undefined) Object.defineProperty(process, "platform", platform);
      for (const socket of listeners) socket.destroy();
      events.close();
      server.close();
    },
  };
};

describe("installCompanion under Hyprland", () => {
  it("keeps the scaled grip through a hint collapse, release and immediate re-grab", async () => {
    const hyprland = await fakeHyprland("Gram companion");
    try {
      const { on, handle, companion, companionApi } = setUp();
      hyprland.monitor.scale = 1.25;
      companionApi.open();
      companion.emit("ready-to-show");
      const own = { sender: companion.webContents };
      const placement = () => handle.get(Channels.companionPlacement)?.(undefined, own);
      await placement();
      const scale = 1.69921875;
      const corner = "top-right";
      const fit = (width: number) =>
        on.get(Channels.companionFit)?.(own, { width, height: 64, corner, scale });
      fit(233);
      await placement();
      expect(hyprland.window.size).toEqual([317, 87]);

      const grip = { x: 32, y: 32, scale, corner };
      Object.assign(hyprland.cursor, {
        x: (hyprland.window.at[0] ?? 0) + 230 + 43,
        y: (hyprland.window.at[1] ?? 0) + 43,
      });
      companion.webContents.emit("before-mouse-event", {}, { type: "mouseDown", button: "left" });
      // A 317 layout pixel hint rounds to 234 CSS pixels on the right, shifting the
      // local grip by a CSS pixel. Use the actual press when it agrees within rounding.
      await placement();
      Object.assign(hyprland.cursor, { x: 1100, y: 400 });
      on.get(Channels.companionDragStart)?.(own, { ...grip, x: 30.6 });
      await vi.waitFor(() => expect(hyprland.window.at).toEqual([1100 - 230 - 43, 357]));
      fit(64);
      on.get(Channels.companionDragEnd)?.(own, undefined);
      on.get(Channels.companionDragStart)?.(own, grip);
      await vi.waitFor(() => expect(hyprland.window.at).toEqual([1057, 357]));
      Object.assign(hyprland.cursor, { x: 920, y: 300 });
      await vi.waitFor(() => expect(hyprland.window.at).toEqual([877, 257]));
      companion.webContents.emit("before-mouse-event", {}, { type: "mouseUp", button: "left" });
      expect(await placement()).toBe(corner);
      expect(hyprland.window.at).toEqual([877, 257]);
      expect(hyprland.window.size).toEqual([87, 87]);
      await companionApi.close();
    } finally {
      hyprland.close();
    }
  });

  it("lands on the destination display and ignores pointer motion after focus loss", async () => {
    const hyprland = await fakeHyprland("Gram companion");
    try {
      const { on, handle, companion, companionApi } = setUp();
      hyprland.monitors.push({ x: 1920, y: 0, width: 1600, height: 900, scale: 1.25 });
      companionApi.open();
      companion.emit("ready-to-show");
      const own = { sender: companion.webContents };
      const placement = () => handle.get(Channels.companionPlacement)?.(undefined, own);
      await placement();
      Object.assign(hyprland.cursor, { x: 1922, y: 719 });
      const grip = { x: 40, y: 24, scale: 1 };
      on.get(Channels.companionDragStart)?.({ sender: {} }, grip);
      expect(await placement()).toBe("top-right");
      on.get(Channels.companionDragStart)?.(own, grip);
      await vi.waitFor(() => expect(hyprland.window.at).toEqual([1920, 656]));
      Object.assign(hyprland.cursor, { x: 2000, y: 719 });
      await vi.waitFor(() => expect(hyprland.window.at).toEqual([1960, 656]));
      companion.webContents.emit("blur");
      Object.assign(hyprland.cursor, { x: 400, y: 300 });
      expect(await placement()).toBe("bottom-left");
      expect(hyprland.window.at).toEqual([1960, 656]);
      await companionApi.close();
    } finally {
      hyprland.close();
    }
  });

  it("sizes the window in the compositor's pixels under a text scale, and locks it there itself", async () => {
    const hyprland = await fakeHyprland("Gram companion");
    try {
      const { on, companion, companionApi } = setUp();
      companionApi.open();
      companion.emit("ready-to-show");
      await vi.waitFor(() => expect(companion.setResizable).toHaveBeenCalledWith(true));

      on.get(Channels.companionFit)?.(
        { sender: companion.webContents },
        { width: 300, height: 200, corner: "top-left", scale: 1.1875 },
      );
      await vi.waitFor(() => expect(hyprland.window.size).toEqual([357, 238]));
      expect(hyprland.dispatches).toContainEqual(
        expect.stringContaining('prop = "max_size", value = "357 238"'),
      );
      expect(hyprland.dispatches).toContainEqual(
        expect.stringContaining('prop = "min_size", value = "357 238"'),
      );
      expect(companion.setResizable).not.toHaveBeenCalledWith(false);
    } finally {
      hyprland.close();
    }
  });
});

describe("installCompanion resizing under Hyprland", () => {
  it("grows and shrinks the window from its corner without it ever leaving that corner", async () => {
    const hyprland = await fakeHyprland("Gram companion");
    try {
      const { on, companion, companionApi } = setUp();
      companionApi.open();
      companion.emit("ready-to-show");
      await vi.waitFor(() => expect(hyprland.window.at).toEqual([1840, 16]));
      hyprland.window.at = [100, 100];
      hyprland.places.length = 0;
      const fit = (width: number, height: number) =>
        on.get(Channels.companionFit)?.(
          { sender: companion.webContents },
          { width, height, corner: "top-left", scale: 1 },
        );

      fit(284, 88);
      await vi.waitFor(() => expect(hyprland.window.size).toEqual([284, 88]));
      fit(64, 64);
      await vi.waitFor(() => expect(hyprland.window.size).toEqual([64, 64]));
      expect(hyprland.places).toEqual(hyprland.places.map(() => [100, 100]));
      expect(hyprland.window.at).toEqual([100, 100]);
    } finally {
      hyprland.close();
    }
  });
});

describe("installCompanion when Hyprland strands its window", () => {
  it("opens the window again once a monitor comes back and the window is on none", async () => {
    const hyprland = await fakeHyprland("Gram companion");
    try {
      const { handle, companion, companionApi, created } = setUp(true);
      companionApi.open();
      companion.emit("ready-to-show");
      await vi.waitFor(() => expect(hyprland.listening()).toBe(3));
      await vi.waitFor(() => expect(hyprland.window.at).toEqual([1840, 16]));

      const before = hyprland.reads.clients;
      hyprland.emit("monitoradded>>HDMI-A-1");
      await vi.waitFor(() => expect(hyprland.reads.clients).toBeGreaterThan(before), {
        timeout: 3000,
      });
      expect(created).toHaveLength(1);

      hyprland.window.monitor = -1;
      hyprland.window.at = [5000, 5000];
      await handle.get(Channels.companionPlacement)?.(undefined, { sender: companion.webContents });
      hyprland.emit("monitorremoved>>HDMI-A-1");
      hyprland.emit("monitoradded>>HDMI-A-1");
      await vi.waitFor(() => expect(created).toHaveLength(2), { timeout: 3000 });
      expect(companion.isDestroyed()).toBe(true);
      expect(companionApi.isOpen()).toBe(true);

      hyprland.window.monitor = 0;
      created[1]?.emit("ready-to-show");
      await vi.waitFor(() => expect(hyprland.window.at).toEqual([1840, 16]));
    } finally {
      hyprland.close();
    }
  });
});

describe("scaled", () => {
  it("sizes the window for the page as it is drawn, whatever zoom the page carries", () => {
    const size = { width: 64, height: 64, corner: "top-left" as const };
    expect(scaled(size, 1.2)).toEqual({ width: 77, height: 77, corner: "top-left" });
    expect(scaled(size, 1)).toBe(size);
    expect(scaled(size, Number.NaN)).toBe(size);
  });
});

describe("installCompanion telling the page its surroundings", () => {
  it("knows a share that started before the companion opened, and tells it to a page that asks late", async () => {
    const hyprland = await fakeHyprland("Gram companion");
    try {
      const { handle, companion, companionApi } = setUp();
      await vi.waitFor(() => expect(hyprland.listening()).toBeGreaterThanOrEqual(1));
      hyprland.emit("screencast>>1,0");
      const now = (sender: object) =>
        handle.get(Channels.companionSurroundingsNow)?.(undefined, { sender });
      companionApi.open();
      expect(await now(companion.webContents)).toBeUndefined();
      companion.emit("ready-to-show");
      await vi.waitFor(async () =>
        expect(await now(companion.webContents)).toMatchObject({ sharing: true, watched: true }),
      );
      expect(await now(appWindow().webContents)).toBeUndefined();

      hyprland.emit("screencast>>0,0");
      await vi.waitFor(async () =>
        expect(await now(companion.webContents)).toMatchObject({ sharing: false }),
      );
    } finally {
      hyprland.close();
    }
  });
});
