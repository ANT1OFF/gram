/* oxlint-disable anti-slop/no-module-mocking -- Electron runs only inside its own binary, so the test stands in for it */
// The ask's card in the app's window: a yes counts only once the card and its window kept still
// for a full second, and a window that goes, or has no room, never leaves a yes behind.

import type { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ASK_ARM_MS } from "./ask-page.ts";
import { type AskSurface, makeAskQueue } from "./ask-queue.ts";
import { offerView } from "./ask-view.ts";

const fake = vi.hoisted(() => ({ height: 200, views: [] as unknown[], windows: [] as unknown[] }));

vi.mock("electron", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  class Contents extends Emitter {
    closed = false;
    readonly ran: string[] = [];
    setVisualZoomLevelLimits = async () => {};
    setWindowOpenHandler = () => {};
    isDestroyed = () => this.closed;
    isFocused = () => false;
    focus = () => {};
    getZoomFactor = () => 1;
    close = () => {
      this.closed = true;
    };
    loadURL = async () => void this.emit("did-finish-load");
    executeJavaScript = async (script: string) => {
      this.ran.push(script);
      return fake.height;
    };
  }
  class WebContentsView {
    readonly webContents = new Contents();
    visible = true;
    bounds = { x: 0, y: 0, width: 0, height: 0 };
    readonly options: { webPreferences: Electron.WebPreferences };
    constructor(options: { webPreferences: Electron.WebPreferences }) {
      this.options = options;
      fake.views.push(this);
    }
    setVisible = (visible: boolean) => {
      this.visible = visible;
    };
    setBorderRadius = () => {};
    setBackgroundColor = () => {};
    getBounds = () => this.bounds;
    setBounds = (bounds: Electron.Rectangle) => {
      this.bounds = bounds;
    };
  }
  class Window extends Emitter {
    readonly webContents = new Contents();
    readonly children: unknown[] = [];
    readonly contentView = {
      addChildView: (view: unknown) => this.children.push(view),
      removeChildView: (view: unknown) => this.children.splice(this.children.indexOf(view), 1),
    };
    size = [1200, 800];
    destroyed = false;
    constructor() {
      super();
      fake.windows.push(this);
    }
    getContentSize = () => this.size;
    getSize = () => this.size;
    setContentSize = () => {};
    setPosition = () => {};
    showInactive = () => {};
    hide = () => {};
    isVisible = () => false;
    isDestroyed = () => this.destroyed;
    loadURL = () => this.webContents.loadURL();
    destroy = () => {
      this.destroyed = true;
      this.emit("closed");
    };
  }
  return {
    app: new Emitter(),
    BrowserWindow: Window,
    screen: {
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1200, height: 800 } }),
    },
    WebContentsView,
  };
});

const { BrowserWindow: FakeWindow } = await import("electron");
const { makeAskCard } = await import("./ask-card.ts");

interface Contents extends EventEmitter {
  readonly closed: boolean;
  readonly ran: string[];
}
interface View {
  readonly webContents: Contents;
  readonly visible: boolean;
  readonly bounds: Electron.Rectangle;
  readonly options: { webPreferences: Electron.WebPreferences };
}
interface Host extends EventEmitter {
  readonly children: View[];
  size: number[];
  destroy(): void;
}

const COLORS = {
  background: "#fff",
  foreground: "#111",
  muted: "#666",
  border: "#ccc",
  accent: "#25f",
  onAccent: "#fff",
  warning: "#a50",
  fill: "#f5f5f5",
  edge: "#a50",
};
const VIEW = offerView({ heading: "Lend?", body: "", allowLabel: "Yes", refuseLabel: "No" });
const SHOW = "show-aaaaaaaa";

const setUp = async (prompt = { x: 200, y: 640, width: 800, height: 120 }) => {
  const clock = { at: 0 };
  const answers: string[] = [];
  const gone: string[] = [];
  const host = new FakeWindow() as unknown as Host;
  const card = makeAskCard({
    host: () => host as unknown as BrowserWindow,
    look: async () => ({ prompt }),
    colors: () => COLORS,
    answered: (_show, answer) => answers.push(answer),
    gone: (show) => gone.push(show),
    elapsed: () => clock.at,
  });
  await card.show(SHOW, VIEW);
  let count = 0;
  const say = (view: { readonly webContents: Contents }, answer: string) => {
    count += 1;
    const event = { preventDefault: () => {} };
    view.webContents.emit("page-title-updated", event, `gram-ask:${SHOW}:${answer}:${count}`);
  };
  return { clock, answers, gone, host, card, say, view: host.children[0]! };
};

beforeEach(() => {
  fake.height = 200;
  fake.views.length = 0;
  fake.windows.length = 0;
});

describe("the ask's card", () => {
  it("is a view apart: its own session, no preload, and nothing of the page's", async () => {
    const { view } = await setUp();
    expect(view.visible).toBe(true);
    expect(view.options.webPreferences).toMatchObject({
      partition: "gram-ask",
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      focusOnNavigation: false,
    });
    expect(view.options.webPreferences).not.toHaveProperty("preload");
  });

  it.each(["move", "resize", "show", "restore", "focus"])(
    "takes no yes within a second of its window's %s",
    async (event) => {
      const { clock, answers, host, say, view } = await setUp();
      clock.at = ASK_ARM_MS;
      const ran = view.webContents.ran.length;
      host.emit(event);
      expect(view.webContents.ran.slice(ran)).toContain("window.rearmAsk()");
      clock.at += ASK_ARM_MS - 1;
      say(view, "allow");
      expect(answers).toEqual([]);
      clock.at += 1;
      say(view, "allow");
      expect(answers).toEqual(["allow"]);
    },
  );

  it("holds a longer yes to the same second, and starts it again when nothing came of it", async () => {
    const { clock, answers, card, say, view } = await setUp();
    clock.at = ASK_ARM_MS - 1;
    say(view, "choice-0");
    expect(answers).toEqual([]);
    clock.at = ASK_ARM_MS;
    say(view, "choice-0");
    say(view, "choice-12");
    expect(answers).toEqual(["choice-0"]);
    card.again(SHOW);
    expect(view.webContents.ran.at(-1)).toBe("window.rearmAsk()");
    say(view, "allow");
    expect(answers).toEqual(["choice-0"]);
  });

  it("takes a no at once, and answers nothing when its window closes or its page dies", async () => {
    const first = await setUp();
    first.say(first.view, "refuse");
    expect(first.answers).toEqual(["refuse"]);
    const second = await setUp();
    second.host.destroy();
    expect([second.gone, second.answers]).toEqual([[SHOW], []]);
    const third = await setUp();
    third.view.webContents.emit("render-process-gone");
    expect([third.gone, third.answers]).toEqual([[SHOW], []]);
    expect(third.host.children).toEqual([]);
  });

  it("moves to a window of its own when its window gets too small, and starts its second again", async () => {
    const { clock, answers, gone, host, say } = await setUp();
    clock.at = ASK_ARM_MS;
    host.size = [360, 200];
    host.emit("resize");
    expect(host.children).toEqual([]);
    await vi.waitFor(() => expect(fake.windows).toHaveLength(2));
    const apart = fake.windows[1] as { webContents: Contents };
    say(apart, "allow");
    expect([answers, gone]).toEqual([[], []]);
    clock.at += ASK_ARM_MS;
    say(apart, "allow");
    expect(answers).toEqual(["allow"]);
  });

  it("goes over a prompt box that leaves too little room, and stays there until a resize", async () => {
    fake.height = 472;
    const { host, view } = await setUp({ x: 0, y: 272, width: 380, height: 10 });
    expect(view.bounds).toEqual({ x: 240, y: 316, width: 720, height: 472 });
    const event = { preventDefault: () => {} };
    view.webContents.emit("page-title-updated", event, `gram-ask-size:${SHOW}:210:9`);
    expect(view.bounds).toEqual({ x: 240, y: 578, width: 720, height: 210 });
    host.emit("resize");
    await vi.waitFor(() => expect(view.bounds.width).toBe(380));
  });

  it("goes on with the next ask after a quit that was called off", async () => {
    const host = new FakeWindow() as unknown as Host;
    const clock = { at: 0 };
    const card = (): AskSurface =>
      makeAskCard({
        host: () => host as unknown as BrowserWindow,
        look: async () => ({}),
        colors: () => COLORS,
        answered: (show, answer) => queue.answered(show, answer),
        gone: (show) => queue.gone(show),
        elapsed: () => clock.at,
      });
    let surface = card();
    const queue = makeAskQueue({
      surface: {
        show: (show, view) => surface.show(show, view),
        withdraw: (show, why) => surface.withdraw(show, why),
        again: (show) => surface.again(show),
        hide: () => surface.hide(),
      },
      view: () => VIEW,
      notify: () => {},
      elapsed: () => clock.at,
    });
    const { signal } = new AbortController();
    const first = queue.offer(VIEW, signal);
    await vi.waitFor(() => expect(host.children[0]?.visible).toBe(true));
    const second = queue.offer(VIEW, signal);
    surface.hide();
    expect(host.children).toEqual([]);
    surface = card();
    queue.surfaceGone();
    expect(await first).toBe(false);
    await vi.waitFor(() => expect(host.children[0]?.visible).toBe(true));
    clock.at = ASK_ARM_MS;
    const { webContents } = host.children[0]!;
    const show = /"([\w-]{16})"/.exec(
      webContents.ran.find((each) => each.includes("showAsk"))!,
    )![1];
    const event = { preventDefault: () => {} };
    webContents.emit("page-title-updated", event, `gram-ask:${show}:allow:1`);
    expect(await second).toBe(true);
  });
});
