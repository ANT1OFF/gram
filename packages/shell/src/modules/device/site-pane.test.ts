/* oxlint-disable anti-slop/no-module-mocking -- Electron runs only inside its own binary, so the test stands in for it */
// A server's site in the main window's pane: signed in only after the person's own click in the
// app's page, through the same one-time sign-in as its window, then on the pane page; hidden until
// that page is there, while an overlay covers it, and on another page; one view per window.

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

type Listener = (...args: Array<unknown>) => void;
type Handler = (event: unknown, ...args: Array<unknown>) => unknown;
const appEvents = new EventEmitter();
const handlers = new Map<string, Handler>();

class FakeContents extends EventEmitter {
  url = "";
  readonly mainFrame = { url: "", origin: "" };
  readonly debugger = Object.assign(new EventEmitter(), { isAttached: () => false });
  readonly loads: Array<{ url: string; extraHeaders?: string }> = [];
  closed = false;
  focused = false;
  zoom = 1;
  setWindowOpenHandler() {}
  getURL() {
    return this.url;
  }
  getZoomFactor() {
    return this.zoom;
  }
  async loadURL(url: string, options?: { extraHeaders?: string }) {
    this.loads.push({ url, ...(options?.extraHeaders === undefined ? {} : options) });
  }
  isDestroyed() {
    return this.closed;
  }
  close() {
    this.closed = true;
  }
  focus() {
    this.focused = true;
  }
  isFocused() {
    return this.focused;
  }
  fire(event: string, ...args: Array<unknown>) {
    for (const listener of this.listeners(event) as Array<Listener>) listener(...args);
  }
}

class FakeView {
  static made: Array<FakeView> = [];
  readonly webContents = new FakeContents();
  visible = true;
  bounds: unknown;
  constructor() {
    FakeView.made.push(this);
  }
  setVisible(visible: boolean) {
    this.visible = visible;
  }
  getVisible() {
    return this.visible;
  }
  setBounds(bounds: unknown) {
    this.bounds = bounds;
  }
}

class FakeWindow extends EventEmitter {
  static byContents = new Map<unknown, FakeWindow>();
  static fromWebContents(contents: unknown) {
    return FakeWindow.byContents.get(contents) ?? null;
  }
  readonly webContents = new FakeContents();
  readonly children: Array<FakeView> = [];
  readonly contentView = {
    addChildView: (view: FakeView) => this.children.push(view),
    removeChildView: (view: FakeView) => {
      this.children.splice(this.children.indexOf(view), 1);
    },
  };
  constructor() {
    super();
    FakeWindow.byContents.set(this.webContents, this);
  }
  isDestroyed() {
    return false;
  }
  isVisible() {
    return true;
  }
  getContentSize() {
    return [1200, 800];
  }
}

vi.mock("electron", () => ({
  app: {
    on: (event: string, listener: Listener) => appEvents.on(event, listener),
    commandLine: { hasSwitch: () => false },
  },
  dialog: { showMessageBox: async () => ({ response: 0 }) },
  BrowserWindow: FakeWindow,
  WebContentsView: FakeView,
  ipcMain: {
    removeHandler: (channel: string) => handlers.delete(channel),
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
  },
  webContents: { getAllWebContents: () => [] },
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler: () => undefined,
      setPermissionCheckHandler: () => undefined,
      setDevicePermissionHandler: () => undefined,
      on: () => undefined,
      clearStorageData: async () => undefined,
      clearCache: async () => undefined,
    }),
  },
}));

const { makeSiteWindows } = await import("./site-window.ts");
const { HOSTED_SITE_AGENT_LOGIN } = await import("./site-channel.ts");
const { isDecisionContents } = await import("../../electron/decision-windows.ts");

const ORIGIN = "https://hosted.example";
const PANE = `${ORIGIN}/pane/w/hw-1`;
const SIGN_IN = { url: `${ORIGIN}/auth/desktop-site`, extraHeaders: "Authorization: DPoP t\n" };
const BOX = { x: 260, y: 40, width: 700, height: 600 };

const setup = () => {
  const asked: Array<string> = [];
  const offered: Array<string> = [];
  const windows = makeSiteWindows({
    preload: "/site-preload.js",
    turnGrant: () => undefined,
    openLink: (url) => offered.push(url),
    signIn: async (origin, workspace) => {
      asked.push(`${origin} ${workspace}`);
      return SIGN_IN;
    },
  });
  const win = new FakeWindow();
  appEvents.emit("web-contents-created", {}, win.webContents);
  return { panes: windows.pane, windows, win, app: win.webContents, asked, offered };
};

const landed = (view: FakeView, url: string) => {
  view.webContents.url = url;
  view.webContents.fire("did-navigate", {}, url);
};

describe("a server's site in the main window's pane", () => {
  it("signs in after the person's click, then loads the pane page, shown only once it is there", async () => {
    const { panes, app, asked } = setup();
    app.fire("input-event", {}, { type: "mouseDown" });
    expect(panes.show(ORIGIN, "hw-1", PANE, BOX, app as never)).toEqual({ ok: true });
    const view = FakeView.made.at(-1)!;
    await vi.waitFor(() => expect(view.webContents.loads).toEqual([SIGN_IN]));
    expect(asked).toEqual([`${ORIGIN} hw-1`]);
    expect(view.visible).toBe(false);
    // The server signs it in and sends it to a page of its own: the pane page comes next.
    landed(view, `${ORIGIN}/w/hw-1`);
    expect(view.webContents.loads.at(-1)).toEqual({ url: PANE });
    expect(view.visible).toBe(false);
    landed(view, PANE);
    expect(view.visible).toBe(true);
    expect(view.bounds).toEqual(BOX);
    expect(isDecisionContents(view.webContents as never)).toBe(true);
  });

  it("loads the pane page signed out when no click came first", async () => {
    const { panes, app, asked } = setup();
    panes.show(ORIGIN, "hw-1", PANE, BOX, app as never);
    const view = FakeView.made.at(-1)!;
    await vi.waitFor(() => expect(view.webContents.loads).toEqual([{ url: PANE }]));
    expect(asked).toEqual([]);
  });

  it("keeps the request with the sign-in on the server's origin", async () => {
    const { panes, app } = setup();
    app.fire("input-event", {}, { type: "mouseDown" });
    panes.show(ORIGIN, "hw-1", PANE, BOX, app as never);
    const view = FakeView.made.at(-1)!;
    await vi.waitFor(() => expect(view.webContents.loads).toEqual([SIGN_IN]));
    const away = { url: "https://elsewhere.example/", preventDefault: vi.fn() };
    view.webContents.fire("will-redirect", away);
    expect(away.preventDefault).toHaveBeenCalled();
    expect(view.webContents.loads.at(-1)).toEqual({ url: PANE });
  });

  it("hides for an overlay or another page and comes back as it was, moved where asked", async () => {
    const { panes, app, win } = setup();
    panes.show(ORIGIN, "hw-1", PANE, BOX, app as never);
    const view = FakeView.made.at(-1)!;
    await vi.waitFor(() => expect(view.webContents.loads).toHaveLength(1));
    landed(view, PANE);
    view.webContents.focused = true;
    panes.hide(app as never);
    expect(view.visible).toBe(false);
    // The app's own page gets the keys back while the view is out of sight.
    expect(win.webContents.focused).toBe(true);
    const moved = { x: 64, y: 40, width: 900, height: 600 };
    panes.show(ORIGIN, "hw-1", PANE, moved, app as never);
    expect(FakeView.made.at(-1)).toBe(view);
    expect(view.visible).toBe(true);
    expect(view.bounds).toEqual(moved);
    expect(view.webContents.loads).toHaveLength(1);
  });

  it("hides as the app's page reloads, which can't ask for it then", async () => {
    const { panes, app } = setup();
    panes.show(ORIGIN, "hw-1", PANE, BOX, app as never);
    const view = FakeView.made.at(-1)!;
    await vi.waitFor(() => expect(view.webContents.loads).toHaveLength(1));
    landed(view, PANE);
    app.fire("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    expect(view.visible).toBe(true);
    app.fire("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    expect(view.visible).toBe(false);
  });

  it("keeps to the server's origin: another site goes through the link-trust prompt", async () => {
    const { panes, app, offered } = setup();
    panes.show(ORIGIN, "hw-1", PANE, BOX, app as never);
    const view = FakeView.made.at(-1)!;
    await vi.waitFor(() => expect(view.webContents.loads).toHaveLength(1));
    landed(view, PANE);
    const inside = { url: `${ORIGIN}/pane/w/hw-1/t/1`, preventDefault: vi.fn() };
    view.webContents.fire("will-navigate", inside);
    expect(inside.preventDefault).not.toHaveBeenCalled();
    for (const event of ["will-navigate", "will-redirect"]) {
      const away = { url: "https://phish.example/", preventDefault: vi.fn() };
      view.webContents.fire(event, away);
      expect(away.preventDefault, event).toHaveBeenCalled();
    }
    expect(offered).toEqual(["https://phish.example/"]);
  });

  it("takes the keys as it opens, and after an overlay only if it had them", async () => {
    const { panes, app } = setup();
    panes.show(ORIGIN, "hw-1", PANE, BOX, app as never);
    const view = FakeView.made.at(-1)!;
    await vi.waitFor(() => expect(view.webContents.loads).toHaveLength(1));
    landed(view, PANE);
    expect(view.webContents.focused).toBe(true);
    // The person typed in the app's own page; a toast comes and goes over the pane.
    view.webContents.focused = false;
    app.focused = true;
    panes.hide(app as never);
    panes.show(ORIGIN, "hw-1", PANE, BOX, app as never);
    expect(view.webContents.focused).toBe(false);
    // Typing in the pane; an overlay comes and goes: the keys go back to the pane.
    view.webContents.focused = true;
    app.focused = false;
    panes.hide(app as never);
    expect(app.focused).toBe(true);
    view.webContents.focused = false;
    panes.show(ORIGIN, "hw-1", PANE, BOX, app as never);
    expect(view.webContents.focused).toBe(true);
  });

  it("keeps one view per window: another workspace takes its place", async () => {
    const { panes, app, win } = setup();
    panes.show(ORIGIN, "hw-1", PANE, BOX, app as never);
    const first = FakeView.made.at(-1)!;
    panes.show(ORIGIN, "hw-2", `${ORIGIN}/pane/w/hw-2`, BOX, app as never);
    const second = FakeView.made.at(-1)!;
    expect(second).not.toBe(first);
    expect(first.webContents.closed).toBe(true);
    expect(win.children).toEqual([second]);
  });

  it("is shown only for an app window's own page, over a box inside it", () => {
    const { panes, app } = setup();
    const stranger = new FakeContents();
    expect(panes.show(ORIGIN, "hw-1", PANE, BOX, stranger as never)).toMatchObject({ ok: false });
    expect(panes.show(ORIGIN, "hw-1", PANE, { x: 0 }, app as never)).toMatchObject({ ok: false });
  });

  it("closes the server's panes as the person signs out there", async () => {
    const { panes, windows, app, win } = setup();
    panes.show(ORIGIN, "hw-1", PANE, BOX, app as never);
    const view = FakeView.made.at(-1)!;
    await windows.forget(ORIGIN);
    expect(view.webContents.closed).toBe(true);
    expect(win.children).toEqual([]);
  });

  it("ends a call for an agent's login under way in it as it hides", async () => {
    let call: { current: () => boolean; there: () => boolean } | undefined;
    let answered: (() => void) | undefined;
    const windows = makeSiteWindows({
      preload: "/site-preload.js",
      turnGrant: () => undefined,
      openLink: () => undefined,
      agentLogin: async (taken) => {
        call = taken;
        await new Promise<void>((resolve) => {
          answered = resolve;
        });
        return { outcome: taken.current() ? "declined" : "refused" };
      },
    });
    const win = new FakeWindow();
    appEvents.emit("web-contents-created", {}, win.webContents);
    windows.pane.show(ORIGIN, "hw-1", PANE, BOX, win.webContents as never);
    const view = FakeView.made.at(-1)!;
    await vi.waitFor(() => expect(view.webContents.loads).toHaveLength(1));
    landed(view, PANE);
    Object.assign(view.webContents.mainFrame, { url: PANE, origin: ORIGIN });
    view.webContents.focused = true;
    view.webContents.fire("input-event", {}, { type: "mouseDown" });
    const asking = handlers.get(HOSTED_SITE_AGENT_LOGIN)!(
      { sender: view.webContents, senderFrame: view.webContents.mainFrame },
      { agent: "antigravity" },
    );
    await vi.waitFor(() => expect(call).toBeDefined());
    expect([call?.current(), call?.there()]).toEqual([true, true]);
    windows.pane.hide(win.webContents as never);
    windows.pane.show(ORIGIN, "hw-1", PANE, BOX, win.webContents as never);
    expect(view.visible).toBe(true);
    // Shown again, it is not the same call's page: what was under way stays ended.
    expect([call?.current(), call?.there()]).toEqual([false, false]);
    answered?.();
    expect(await asking).toEqual({ outcome: "refused" });
  });
});
