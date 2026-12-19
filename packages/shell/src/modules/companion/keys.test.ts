/* oxlint-disable anti-slop/no-module-mocking -- Electron runs only inside its own binary, so the test stands in for it */
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const windows: object[] = [];
const held = new Set<string>();
const AREA = { x: 0, y: 0, width: 1920, height: 1080 };
vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => windows, getFocusedWindow: () => null },
  app: { on: () => undefined, whenReady: () => Promise.resolve() },
  globalShortcut: {
    register: (accelerator: string) => {
      held.add(accelerator);
      return true;
    },
    unregister: (accelerator: string) => held.delete(accelerator),
  },
  screen: {
    getPrimaryDisplay: () => ({ workArea: AREA }),
    getAllDisplays: () => [{ workArea: AREA }],
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
  },
}));

const { installCompanion } = await import("./main.ts");
const { installCompanionGlobalKeys } = await import("./keys.ts");
const { Channels } = await import("../../channels.ts");

const companionWindow = () => {
  const events = new EventEmitter();
  let destroyed = false;
  return {
    webContents: Object.assign(new EventEmitter(), {
      isDestroyed: () => destroyed,
      getZoomFactor: () => 1,
      send: () => undefined,
    }),
    once: (name: string, listener: () => void) => events.once(name, listener),
    emit: (name: string) => events.emit(name),
    isDestroyed: () => destroyed,
    showInactive: () => undefined,
    setResizable: () => undefined,
    getBounds: () => ({ x: 100, y: 100, width: 64, height: 64 }),
    getSize: () => [64, 64],
    isVisible: () => !destroyed,
    show: () => undefined,
    hide: () => undefined,
    setBounds: () => undefined,
    setPosition: () => undefined,
    close: () => {
      destroyed = true;
      events.emit("closed");
    },
  };
};

const appWindow = () => ({
  webContents: { isDestroyed: () => false, send: () => undefined },
  isDestroyed: () => false,
});

const setUp = () => {
  const handle = new Map<string, (arg: unknown, event: { sender: object }) => unknown>();
  const ipc = {
    on: () => undefined,
    handle: (channel: string, handler: (arg: unknown, event: never) => unknown) =>
      handle.set(channel, handler as never),
  };
  const companion = companionWindow();
  let keys: ReturnType<typeof installCompanionGlobalKeys> | undefined;
  const companionApi = installCompanion(ipc, {
    create: () => companion as never,
    storePath: join(mkdtempSync(join(tmpdir(), "gram-companion-")), "companion.json"),
    title: "Gram companion",
    onChange: (open) => keys?.companionOpen(open),
  });
  keys = installCompanionGlobalKeys(ipc, () => undefined);
  const choose = (chosen: object) =>
    handle.get(Channels.companionGlobalKeys)?.(chosen, { sender: {} });
  return { companion, companionApi, choose };
};

const KEYS = { summon: "Control+Alt+Space", talk: "Control+Alt+V" };

describe("the companion's keys from any app", () => {
  beforeEach(() => {
    windows.length = 0;
    held.clear();
    vi.stubEnv("XDG_SESSION_TYPE", "x11");
    vi.stubEnv("HYPRLAND_INSTANCE_SIGNATURE", undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("are held only while the companion is open, and let go when its tray closes it with no app window left", async () => {
    windows.push(appWindow());
    const { companion, companionApi, choose } = setUp();
    await choose(KEYS);
    expect([...held]).toEqual([]);

    companionApi.open();
    companion.emit("ready-to-show");
    await vi.waitFor(() => expect(new Set(held)).toEqual(new Set([KEYS.summon, KEYS.talk])));

    windows.length = 0;
    await companionApi.close();
    await vi.waitFor(() => expect([...held]).toEqual([]));
  });
});
