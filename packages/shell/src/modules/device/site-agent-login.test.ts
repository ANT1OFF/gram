/* oxlint-disable anti-slop/no-module-mocking -- Electron runs only inside its own binary, so the test stands in for it */
// A hosted site's `sendAgentLogin` is taken only from the server's own top page, its address and
// its document both on its origin now, on a click or Enter main saw on that page just before that
// no other call used, while the window is focused and shown, with no debugger attached and none
// the app takes, at most once a minute, for an agent the app knows. Every other call is answered
// `refused` and nothing is read: the device's answer is never asked for. A taken call is dropped
// when its page goes before the dialog.

import { EventEmitter } from "node:events";
import type { HostedSiteAgentLogin } from "@gram/contracts/desktop-bridge";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SiteAgentLoginCall } from "./site-window.ts";

type Listener = (...args: Array<unknown>) => void;
type Handler = (event: unknown, arg: unknown) => unknown;
const handlers = new Map<string, Handler>();
const switches = new Set<string>();
const dialogs: Array<{ owner: unknown; options: { buttons?: Array<string> } }> = [];
let dialogAnswer = 0;

class FakeContents extends EventEmitter {
  url = "";
  readonly mainFrame = { url: "", origin: "" };
  attached = false;
  focused = true;
  destroyed = false;
  readonly debugger = Object.assign(new EventEmitter(), { isAttached: () => this.attached });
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
    return this.destroyed;
  }
  isFocused() {
    return this.focused;
  }
  fire(event: string, ...args: Array<unknown>) {
    for (const listener of this.listeners(event) as Array<Listener>) listener(...args);
  }
}

class FakeWindow extends EventEmitter {
  static made: Array<FakeWindow> = [];
  readonly webContents = new FakeContents();
  visible = true;
  constructor() {
    super();
    FakeWindow.made.push(this);
  }
  async loadURL() {}
  isDestroyed() {
    return false;
  }
  destroy() {}
  isVisible() {
    return this.visible;
  }
  isMinimized() {
    return false;
  }
  show() {}
  focus() {}
  isFocused() {
    return this.webContents.focused;
  }
  setTitle() {}
}

vi.mock("electron", () => ({
  app: {
    on: () => undefined,
    commandLine: { hasSwitch: (name: string) => switches.has(name) },
  },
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

const { makeSiteWindows, AGENT_LOGIN_EVERY_MS, AGENT_LOGIN_REFOCUS_MS } =
  await import("./site-window.ts");
const { HOSTED_SITE_AGENT_LOGIN, HOSTED_SITE_TURN_GRANT } = await import("./site-channel.ts");

const ORIGIN = "https://hosted.example";
const PAGE = `${ORIGIN}/w/hw-1`;
const AGENT = { agent: "antigravity" };

let clock = 0;
let calls: Array<{ origin: string; workspace: string; agent: string }> = [];
let afterConfirm: ((call: SiteAgentLoginCall) => Promise<HostedSiteAgentLogin>) | undefined;
let stillSignedIn = true;

const setUp = (before?: (site: FakeContents) => void) => {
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
      before?.(FakeWindow.made.at(-1)!.webContents);
      const sending = await call.confirm(
        {
          server: "Example",
          host: "hosted.example",
          organisation: "Acme",
          email: "someone@example.com",
          person: { sub: "person-ada", name: "Ada Lovelace", email: "ada@acme.example" },
        },
        () => stillSignedIn && call.current(),
      );
      if (sending === "refused") return { outcome: "refused" };
      if (!sending) return { outcome: "declined" };
      if (afterConfirm !== undefined) return afterConfirm(call);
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
  site.mainFrame.origin = ORIGIN;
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
  switches.clear();
  afterConfirm = undefined;
  stillSignedIn = true;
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

  it("refuses a document at the server's address whose origin the browser made opaque", async () => {
    const { ask, click, site } = setUp();
    site.mainFrame.origin = "null";
    click();
    expect(await ask()).toEqual({ outcome: "refused" });
    expect(calls).toEqual([]);
  });

  it("refuses while the window is unfocused or hidden, or the app takes a remote debugger", async () => {
    const unfocused = setUp();
    unfocused.click();
    unfocused.site.focused = false;
    expect(await unfocused.ask()).toEqual({ outcome: "refused" });
    const hidden = setUp();
    hidden.click();
    hidden.win.visible = false;
    expect(await hidden.ask()).toEqual({ outcome: "refused" });
    for (const flag of ["remote-debugging-port", "remote-debugging-pipe"]) {
      switches.add(flag);
      const debuggable = setUp();
      debuggable.click();
      expect(await debuggable.ask(), flag).toEqual({ outcome: "refused" });
      switches.clear();
    }
    expect(calls).toEqual([]);
  });

  it("takes no input while a page is on its way in, and forgets it as the page commits", async () => {
    const { ask, click, site } = setUp();
    click();
    site.fire("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    click();
    site.fire("did-navigate");
    expect(await ask()).toEqual({ outcome: "refused" });
    clock += AGENT_LOGIN_EVERY_MS;
    click();
    expect(await ask()).toMatchObject({ outcome: "connected" });
  });

  it("forgets a gesture as the window loses focus", async () => {
    const { ask, click, site } = setUp();
    click();
    site.fire("blur");
    expect(await ask()).toEqual({ outcome: "refused" });
    expect(calls).toEqual([]);
  });

  it("takes no input while a debugger is attached, and forgets one as it leaves", async () => {
    const during = setUp();
    during.site.attached = true;
    during.click();
    during.site.attached = false;
    expect(await during.ask()).toEqual({ outcome: "refused" });
    const before = setUp();
    before.click();
    before.site.attached = true;
    before.site.attached = false;
    before.site.debugger.emit("detach", {}, "target closed");
    expect(await before.ask()).toEqual({ outcome: "refused" });
    expect(calls).toEqual([]);
  });

  it("drops a taken call, with no dialog, when its page went before the dialog", async () => {
    const { ask, click } = setUp((site) => {
      site.fire("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    });
    click();
    expect(await ask()).toEqual({ outcome: "refused" });
    expect(dialogs).toEqual([]);
  });

  it("lets a call without a gesture spend neither the minute nor a later gesture", async () => {
    const { ask, click } = setUp();
    expect(await ask()).toEqual({ outcome: "refused" });
    click();
    expect(await ask()).toMatchObject({ outcome: "connected" });
  });

  it("sends only to the server's own origin, and stops at once when the window closes", async () => {
    const { site, ask, click } = setUp();
    const seen: Array<unknown> = [];
    let closing: Promise<unknown> | undefined;
    afterConfirm = async (call) => {
      const send = (url: string) =>
        call.fetch(url, { method: "GET", headers: {}, signal: AbortSignal.timeout(60_000) });
      seen.push(
        await send("https://elsewhere.example/agent-logins/import").catch(() => "not sent"),
      );
      // A request under way when the window closes is ended, not left to its own timeout.
      site.session.fetch = (_url, init) =>
        new Promise((_resolve, reject) => {
          const signal = init["signal"] as AbortSignal;
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
      closing = send(`${ORIGIN}/agent-logins/imports/a`).catch(() => "aborted");
      expect(call.there()).toBe(true);
      site.destroyed = true;
      site.emit("destroyed");
      seen.push(await closing);
      expect(call.there()).toBe(false);
      seen.push(await send(`${ORIGIN}/agent-logins/imports/a`).catch(() => "not sent"));
      return { outcome: "unavailable" };
    };
    click();
    expect(await ask()).toEqual({ outcome: "unavailable" });
    expect(seen).toEqual(["not sent", "aborted", "not sent"]);
    expect(site.fetched).toEqual([]);
  });

  it("knows the page is gone once it navigates, though the window stays", async () => {
    const { site, ask, click } = setUp();
    afterConfirm = async (call) => {
      site.fire("did-navigate", {}, PAGE);
      expect(call.there()).toBe(false);
      return { outcome: "unavailable" };
    };
    click();
    expect(await ask()).toEqual({ outcome: "unavailable" });
  });

  it("asks for the window's focus before anything is read, apart from the page being there", async () => {
    const { site, ask, click } = setUp();
    const seen: Array<boolean> = [];
    afterConfirm = async (call) => {
      seen.push(call.focused());
      site.focused = false;
      seen.push(call.focused(), call.current());
      return { outcome: "unavailable" };
    };
    click();
    await ask();
    // Focus lost while it waited is no window to read for; the page itself is still there.
    expect(seen).toEqual([true, false, true]);
  });

  it("shows no dialog once its window lost the person's focus while the login was read", async () => {
    vi.useFakeTimers();
    try {
      // A plain read, no OS prompt: the person went to another window meanwhile.
      const { ask, click, site } = setUp((contents) => {
        contents.focused = false;
      });
      click();
      const asking = ask();
      await vi.advanceTimersByTimeAsync(AGENT_LOGIN_REFOCUS_MS);
      expect(await asking).toEqual({ outcome: "refused" });
      expect(dialogs).toEqual([]);
      expect(site.fetched).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the dialog when the window gets the focus back, as it does once an OS prompt closes", async () => {
    vi.useFakeTimers();
    try {
      const { ask, click } = setUp((contents) => {
        contents.focused = false;
        setTimeout(() => {
          contents.focused = true;
          contents.emit("focus");
        }, 500);
      });
      click();
      const asking = ask();
      await vi.advanceTimersByTimeAsync(400);
      // No dialog while the window is still without focus.
      expect(dialogs).toEqual([]);
      await vi.advanceTimersByTimeAsync(AGENT_LOGIN_REFOCUS_MS);
      expect(await asking).toEqual({ outcome: "connected", email: "someone@example.com" });
      expect(dialogs).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows no dialog when the focus goes again, the sign-in ends, or the time is up as the focus comes back", async () => {
    vi.useFakeTimers();
    try {
      const cases: Array<[string, (contents: FakeContents) => void]> = [
        [
          "focus back, then gone again before the dialog",
          (contents) => {
            contents.focused = true;
            contents.emit("focus");
            contents.focused = false;
          },
        ],
        [
          "the sign-in ended while it waited",
          (contents) => {
            stillSignedIn = false;
            contents.focused = true;
            contents.emit("focus");
          },
        ],
        [
          "focus back after the wait, on a clock the timer didn't keep",
          (contents) => {
            clock += AGENT_LOGIN_REFOCUS_MS + 1;
            contents.focused = true;
            contents.emit("focus");
          },
        ],
      ];
      for (const [why, during] of cases) {
        const { ask, click, site } = setUp((contents) => {
          contents.focused = false;
          setTimeout(() => during(contents), 500);
        });
        click();
        const asking = ask();
        await vi.advanceTimersByTimeAsync(AGENT_LOGIN_REFOCUS_MS);
        expect(await asking, why).toEqual({ outcome: "refused" });
        expect(dialogs, why).toEqual([]);
        expect(site.fetched, why).toEqual([]);
        clock += AGENT_LOGIN_EVERY_MS * 10;
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
