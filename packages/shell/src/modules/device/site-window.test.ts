/* oxlint-disable anti-slop/no-module-mocking -- Electron runs only inside its own binary, so the test stands in for it */
// A server's site window opens signed in only after the person's own click or Enter in the app's
// page that asked, keeps the request that carries the one-time sign-in on the server's origin, and
// leaves nothing signed in behind once the person signs out there.

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

type Listener = (...args: Array<unknown>) => void;
const appEvents = new EventEmitter();
const loads: Array<{ url: string; extraHeaders?: string }> = [];
const cleared: Array<string> = [];

class FakeContents extends EventEmitter {
  url = "";
  readonly mainFrame = {};
  readonly debugger = Object.assign(new EventEmitter(), { isAttached: () => false });
  setWindowOpenHandler() {}
  getURL() {
    return this.url;
  }
  /** Sends what Electron sends for a real event, with the listener's arguments. */
  fire(event: string, ...args: Array<unknown>) {
    for (const listener of this.listeners(event) as Array<Listener>) listener(...args);
  }
}

class FakeWindow extends EventEmitter {
  static made: Array<FakeWindow> = [];
  readonly webContents = new FakeContents();
  destroyed = false;
  constructor() {
    super();
    FakeWindow.made.push(this);
  }
  async loadURL(url: string, options?: { extraHeaders?: string }) {
    loads.push({ url, ...(options?.extraHeaders === undefined ? {} : options) });
  }
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    this.destroyed = true;
  }
  show() {}
  focus() {}
  setTitle() {}
}

vi.mock("electron", () => ({
  app: { on: (event: string, listener: Listener) => appEvents.on(event, listener) },
  BrowserWindow: FakeWindow,
  ipcMain: { removeHandler: () => undefined, handle: () => undefined },
  webContents: { getAllWebContents: () => [] },
  session: {
    fromPartition: (partition: string) => ({
      setPermissionRequestHandler: () => undefined,
      setPermissionCheckHandler: () => undefined,
      setDevicePermissionHandler: () => undefined,
      on: () => undefined,
      clearStorageData: async () => {
        cleared.push(`storage ${partition}`);
      },
      clearCache: async () => {
        cleared.push(`cache ${partition}`);
      },
    }),
  },
}));

const { makeSiteWindows } = await import("./site-window.ts");

const ORIGIN = "https://hosted.example";
const PAGE = `${ORIGIN}/w/hw-1`;
const SIGN_IN = { url: `${ORIGIN}/auth/desktop-site`, extraHeaders: "Authorization: DPoP t\n" };

const setup = () => {
  loads.length = 0;
  cleared.length = 0;
  const asked: Array<string> = [];
  const visited: Array<string> = [];
  const windows = makeSiteWindows({
    preload: "/site-preload.js",
    turnGrant: () => undefined,
    openLink: () => undefined,
    visited: (origin, workspace) => visited.push(`${origin} ${workspace}`),
    signIn: async (origin, workspace) => {
      asked.push(`${origin} ${workspace}`);
      return SIGN_IN;
    },
  });
  // The app's own page that asks for the window, as Electron makes it.
  const app = new FakeContents();
  appEvents.emit("web-contents-created", {}, app);
  return { windows, app, asked, visited };
};

describe("a server's site window", () => {
  it("opens the page signed out when no click or Enter in the app's page came first", async () => {
    const { windows, app, asked } = setup();
    windows.open(ORIGIN, "hw-1", PAGE, app as never);
    await vi.waitFor(() => expect(loads).toEqual([{ url: PAGE }]));
    expect(asked).toEqual([]);
  });

  it("opens signed in after the person's own click there, once for that click", async () => {
    const { windows, app, asked } = setup();
    app.fire("input-event", {}, { type: "mouseDown" });
    windows.open(ORIGIN, "hw-1", PAGE, app as never);
    await vi.waitFor(() => expect(loads).toEqual([SIGN_IN]));
    expect(asked).toEqual([`${ORIGIN} hw-1`]);
    windows.close(ORIGIN);
    windows.open(ORIGIN, "hw-1", PAGE, app as never);
    await vi.waitFor(() => expect(loads).toHaveLength(2));
    expect(loads.at(-1)).toEqual({ url: PAGE });
    expect(asked).toHaveLength(1);
  });

  it("says that the person is at the workspace as its page opens and as they come back to it", async () => {
    const { windows, app, visited } = setup();
    windows.open(ORIGIN, "hw-1", PAGE, app as never);
    expect(visited).toEqual([]);
    FakeWindow.made.at(-1)!.webContents.fire("did-navigate");
    expect(visited).toEqual([`${ORIGIN} hw-1`]);
    windows.open(ORIGIN, "hw-1", PAGE, app as never);
    expect(visited).toHaveLength(2);
  });

  it("takes no click from before the app's page went elsewhere", async () => {
    const { windows, app, asked } = setup();
    app.fire("input-event", {}, { type: "mouseDown" });
    app.fire("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    windows.open(ORIGIN, "hw-1", PAGE, app as never);
    await vi.waitFor(() => expect(loads).toEqual([{ url: PAGE }]));
    expect(asked).toEqual([]);
  });

  it("keeps the request with the sign-in on the server's origin", async () => {
    const { windows, app } = setup();
    app.fire("input-event", {}, { type: "mouseDown" });
    windows.open(ORIGIN, "hw-1", PAGE, app as never);
    await vi.waitFor(() => expect(loads).toEqual([SIGN_IN]));
    const site = FakeWindow.made.at(-1)!.webContents;
    const away = { url: "https://elsewhere.example/", preventDefault: vi.fn() };
    site.fire("will-redirect", away);
    expect(away.preventDefault).toHaveBeenCalled();
    expect(loads.at(-1)).toEqual({ url: PAGE });
  });

  it("closes its windows and clears what they kept as the person signs out there", async () => {
    const { windows, app } = setup();
    windows.open(ORIGIN, "hw-1", PAGE, app as never);
    const win = FakeWindow.made.at(-1)!;
    await windows.forget(ORIGIN);
    expect(win.destroyed).toBe(true);
    expect(cleared).toHaveLength(2);
    expect(cleared.every((each) => each.includes("persist:gram-hosted-site-"))).toBe(true);
  });
});
