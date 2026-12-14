/* oxlint-disable anti-slop/no-module-mocking -- Electron runs only inside its own binary, so the test stands in for it */
// A hosted site's `sendAgentLogin` is taken only from the server's own top page, on its origin
// now, on a click or Enter main saw in that window just before that no other call used, with no
// debugger attached, at most once a minute, for an agent the app knows. Every other call is
// answered `refused` and nothing is read: the device's answer is never asked for.

import { EventEmitter } from "node:events";
import type { HostedSiteAgentLogin } from "@gram/contracts/desktop-bridge";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (...args: Array<unknown>) => void;
type Handler = (event: unknown, arg: unknown) => unknown;
const handlers = new Map<string, Handler>();
const dialogs: Array<{ owner: unknown; options: { buttons?: Array<string> } }> = [];
let dialogAnswer = 0;

class FakeContents extends EventEmitter {
  url = "";
  readonly mainFrame = { url: "" };
  attached = false;
  readonly debugger = { isAttached: () => this.attached };
  readonly fetched: Array<{ url: string; init: Record<string, unknown> }> = [];
  readonly session = {
    fetch: async (url: string, init: Record<string, unknown>) => {
      this.fetched.push({ url, init });
      return new Response("{}");
    },
  };
  setWindowOpenHandler() {}
  getURL() {
    return this.url;
  }
  isDestroyed() {
    return false;
  }
  fire(event: string, ...args: Array<unknown>) {
    for (const listener of this.listeners(event) as Array<Listener>) listener(...args);
  }
}

class FakeWindow extends EventEmitter {
  static made: Array<FakeWindow> = [];
  readonly webContents = new FakeContents();
  constructor() {
    super();
    FakeWindow.made.push(this);
  }
  async loadURL() {}
  isDestroyed() {
    return false;
  }
  destroy() {}
  show() {}
  focus() {}
  setTitle() {}
}

vi.mock("electron", () => ({
  app: { on: () => undefined },
  BrowserWindow: FakeWindow,
  dialog: {
    showMessageBox: async (owner: unknown, options: { buttons?: Array<string> }) => {
      dialogs.push({ owner, options });
      return { response: dialogAnswer };
    },
  },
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
    }),
  },
}));

const { makeSiteWindows, AGENT_LOGIN_EVERY_MS } = await import("./site-window.ts");
const { HOSTED_SITE_AGENT_LOGIN, HOSTED_SITE_TURN_GRANT } = await import("./site-channel.ts");

const ORIGIN = "https://hosted.example";
const PAGE = `${ORIGIN}/w/hw-1`;
const AGENT = { agent: "antigravity" };

let clock = 0;
let calls: Array<{ origin: string; workspace: string; agent: string }> = [];

const setUp = () => {
  calls = [];
  dialogs.length = 0;
  dialogAnswer = 0;
  const windows = makeSiteWindows({
    preload: "/site-preload.js",
    turnGrant: () => ({ grant: "synthetic" }) as never,
    openLink: () => undefined,
    elapsed: () => clock,
    platform: "darwin",
    agentLogin: async (call) => {
      calls.push({ origin: call.origin, workspace: call.workspace, agent: call.agent });
      const sending = await call.confirm({
        server: "Example",
        host: "hosted.example",
        organisation: "Acme",
        email: "someone@example.com",
      });
      if (!sending) return { outcome: "declined" };
      await call.fetch(`${ORIGIN}/agent-logins/import`, {
        method: "POST",
        headers: { origin: ORIGIN },
        body: new Uint8Array([1]),
        signal: AbortSignal.timeout(1000),
      });
      return { outcome: "connected", email: "someone@example.com" };
    },
  });
  windows.open(ORIGIN, "hw-1", PAGE, new FakeContents() as never);
  const win = FakeWindow.made.at(-1)!;
  const site = win.webContents;
  site.mainFrame.url = PAGE;
  const ask = (
    arg: unknown = AGENT,
    from: { sender?: unknown; senderFrame?: unknown } = {},
  ): Promise<HostedSiteAgentLogin> =>
    Promise.resolve(
      handlers.get(HOSTED_SITE_AGENT_LOGIN)!(
        { sender: from.sender ?? site, senderFrame: from.senderFrame ?? site.mainFrame },
        arg,
      ) as HostedSiteAgentLogin,
    );
  const click = () => site.fire("input-event", {}, { type: "mouseDown" });
  const enter = () => site.fire("before-input-event", {}, { type: "keyDown", key: "Enter" });
  return { win, site, ask, click, enter };
};

beforeEach(() => {
  clock += AGENT_LOGIN_EVERY_MS * 10;
});

describe("a hosted site's call for an agent's login", () => {
  it("is taken on the person's click in the server's own top page, and asks them first", async () => {
    const { win, site, ask, click } = setUp();
    click();
    expect(await ask()).toEqual({ outcome: "connected", email: "someone@example.com" });
    expect(calls).toEqual([{ origin: ORIGIN, workspace: "hw-1", agent: "antigravity" }]);
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]?.owner).toBe(win);
    expect(dialogs[0]?.options.buttons).toEqual(["Send login", "Cancel"]);
    // Its requests go on the site's own session, with its cookie, and never follow a redirect.
    expect(site.fetched[0]?.init).toMatchObject({
      method: "POST",
      credentials: "include",
      redirect: "error",
      cache: "no-store",
    });
  });

  it("is taken on Enter too, and answers declined when the person chooses Cancel", async () => {
    const { ask, enter, site } = setUp();
    enter();
    dialogAnswer = 1;
    expect(await ask()).toEqual({ outcome: "declined" });
    expect(site.fetched).toEqual([]);
  });

  it("refuses with no click or Enter just before", async () => {
    expect(await setUp().ask()).toEqual({ outcome: "refused" });
    // A click longer ago than two seconds, in a fresh window, so only the gesture's age refuses.
    const { ask, click } = setUp();
    click();
    clock += 2_001;
    expect(await ask()).toEqual({ outcome: "refused" });
    expect(calls).toEqual([]);
    expect(dialogs).toEqual([]);
  });

  it("refuses a gesture a turn grant already used: one gesture, one call", async () => {
    const { ask, click, site } = setUp();
    click();
    const grant = handlers.get(HOSTED_SITE_TURN_GRANT)!(
      { sender: site, senderFrame: site.mainFrame },
      { threadId: "t1" },
    );
    expect(grant).not.toBeNull();
    expect(await ask()).toEqual({ outcome: "refused" });
    expect(calls).toEqual([]);
  });

  it("refuses a second call on the same gesture, and a second call within the minute", async () => {
    const { ask, click } = setUp();
    click();
    expect(await ask()).toMatchObject({ outcome: "connected" });
    expect(await ask()).toEqual({ outcome: "refused" });
    clock += 1_000;
    click();
    expect(await ask()).toEqual({ outcome: "refused" });
    clock += AGENT_LOGIN_EVERY_MS;
    click();
    expect(await ask()).toMatchObject({ outcome: "connected" });
    expect(calls).toHaveLength(2);
  });

  it("refuses from a frame inside the page", async () => {
    const { ask, click } = setUp();
    click();
    expect(await ask(AGENT, { senderFrame: { url: PAGE } })).toEqual({ outcome: "refused" });
    expect(calls).toEqual([]);
  });

  it("refuses when the top page is off the server's origin now", async () => {
    const { ask, click, site } = setUp();
    click();
    site.mainFrame.url = "https://sign-in.example.net/page";
    expect(await ask()).toEqual({ outcome: "refused" });
    site.mainFrame.url = "https://hosted.example.evil.test/w/hw-1";
    click();
    expect(await ask()).toEqual({ outcome: "refused" });
    expect(calls).toEqual([]);
  });

  it("refuses while a debugger is attached to the window, whatever input it dispatched", async () => {
    const { ask, click, site } = setUp();
    site.attached = true;
    click();
    expect(await ask()).toEqual({ outcome: "refused" });
    expect(calls).toEqual([]);
  });

  it("refuses an agent the app doesn't know", async () => {
    for (const arg of [
      { agent: "codex" },
      { agent: "Antigravity" },
      {},
      null,
      "antigravity",
      { agent: ["antigravity"] },
    ]) {
      const { ask, click } = setUp();
      click();
      expect(await ask(arg), JSON.stringify(arg)).toEqual({ outcome: "refused" });
    }
    expect(calls).toEqual([]);
  });

  it("refuses a window or page the site window didn't open", async () => {
    const { ask, click } = setUp();
    click();
    const other = new FakeContents();
    other.mainFrame.url = PAGE;
    other.fire("input-event", {}, { type: "mouseDown" });
    expect(await ask(AGENT, { sender: other, senderFrame: other.mainFrame })).toEqual({
      outcome: "refused",
    });
    expect(calls).toEqual([]);
  });

  it("refuses a second call while one is under way", async () => {
    const { ask, click } = setUp();
    let release: ((answer: { response: number }) => void) | undefined;
    const { dialog } = await import("electron");
    const shown = vi
      .spyOn(dialog, "showMessageBox")
      .mockImplementationOnce(() => new Promise((done) => (release = done)) as never);
    click();
    const first = ask();
    clock += AGENT_LOGIN_EVERY_MS + 1;
    click();
    expect(await ask()).toEqual({ outcome: "refused" });
    release?.({ response: 1 });
    expect(await first).toEqual({ outcome: "declined" });
    shown.mockRestore();
  });
});
