/* oxlint-disable anti-slop/no-module-mocking -- Electron runs only inside its own binary, so the test stands in for it */
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const { installCompanion } = await import("./main.ts");
const { Channels } = await import("../../channels.ts");

const companionWindow = () => {
  const events = new EventEmitter();
  let destroyed = false;
  return {
    webContents: Object.assign(new EventEmitter(), {
      isDestroyed: () => destroyed,
      getZoomFactor: () => 1,
      send: vi.fn(),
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
  webContents: { isDestroyed: () => false, send: vi.fn() },
  isDestroyed: () => false,
});

const setUp = () => {
  const on = new Map<string, (event: { sender: object }, arg: unknown) => void>();
  const handle = new Map<string, (arg: unknown, event: { sender: object }) => unknown>();
  const ipc = {
    on: (channel: string, handler: (event: never, arg: unknown) => void) =>
      on.set(channel, handler as never),
    handle: (channel: string, handler: (arg: unknown, event: never) => unknown) =>
      handle.set(channel, handler as never),
  };
  const companion = companionWindow();
  const companionApi = installCompanion(ipc, {
    create: () => companion as never,
    storePath: join(mkdtempSync(join(tmpdir(), "gram-companion-")), "companion.json"),
    title: "Gram companion",
  });
  const share = (sender: object, entry: unknown) =>
    on.get(Channels.companionSetup)?.({ sender }, entry);
  const latest = () => handle.get(Channels.companionSetupLatest)?.(undefined, { sender: {} });
  return { companion, companionApi, share, latest };
};

describe("the companion's setup between its window and the app's", () => {
  beforeEach(() => {
    windows.length = 0;
    vi.stubEnv("HYPRLAND_INSTANCE_SIGNATURE", undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("carries a change from either side to the other, keeps the latest, and nothing else", () => {
    const main = appWindow();
    windows.push(main);
    const { companion, companionApi, share, latest } = setUp();
    companionApi.open();
    companion.emit("ready-to-show");

    const fromApp = { key: "gram.companion", value: '{"state":{"skin":"pebble"},"version":2}' };
    share(main.webContents, fromApp);
    expect(companion.webContents.send).toHaveBeenCalledWith(Channels.companionSetup, fromApp);

    const fromCompanion = {
      key: "gram.companion-skins",
      value: '{"state":{"own":[]},"version":2}',
    };
    share(companion.webContents, fromCompanion);
    expect(main.webContents.send).toHaveBeenCalledWith(Channels.companionSetup, fromCompanion);

    share(companion.webContents, { key: "gram.settings", value: "{}" });
    expect(main.webContents.send).toHaveBeenCalledTimes(1);
    expect(latest()).toEqual([fromApp, fromCompanion]);
  });
});
