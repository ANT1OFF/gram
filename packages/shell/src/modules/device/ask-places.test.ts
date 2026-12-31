/* oxlint-disable anti-slop/no-module-mocking -- Electron runs only inside its own binary, so the test stands in for it */
// An ask drawn over the place a thread's page keeps for it: the page moves and hides it, and can do
// nothing else. A yes counts only from the ask itself, once it kept still for a full second.
import type { EventEmitter } from "node:events";
import { displayCommand } from "@gram/contracts";
import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ASK_ARM_MS } from "./ask-page.ts";
import type { AskRequest } from "./gate.ts";

const fake = vi.hoisted(() => ({ height: 200, views: [] as unknown[], windows: [] as unknown[] }));
vi.mock("electron", async () => (await import("./ask-electron.testing.ts")).fakeElectron(fake));

const { app, BrowserWindow: FakeWindow } = await import("electron");
const { makeAskPlaces, PLACE_HOLDS_MS } = await import("./ask-places.ts");

interface View {
  readonly webContents: EventEmitter & {
    readonly ran: string[];
    readonly closed: boolean;
    readonly focused: boolean;
  };
  readonly visible: boolean;
  readonly bounds: Electron.Rectangle;
  readonly options: { webPreferences: Electron.WebPreferences };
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
const BOX = { x: 40, y: 100, width: 700, height: 200 };

const request = (requestId: string, command = "npm test"): AskRequest => ({
  approval: {
    origin: "https://gram.example.com",
    workspace: "w1",
    requestId,
    kind: "exec",
    folder: "/code/app",
    target: "/code/app",
    command,
    timeoutMs: 1_000,
  },
  hash: `hash of ${requestId}`,
  folderLabel: "app",
  display: displayCommand(command),
  thread: { id: "t1", title: "Build" },
  actorName: "Ada",
  othersWrote: false,
  inChat: true,
  grantIssuedAt: 0,
});

const world = () => {
  const host = new FakeWindow() as unknown as BrowserWindow & EventEmitter & { children: View[] };
  const tall = vi.fn();
  const notified: Array<string> = [];
  const places = makeAskPlaces({
    host: () => host,
    look: async () => ({}),
    colors: () => COLORS,
    view: ({ display, approval }) => ({
      heading: "Run a command",
      kind: approval.kind,
      server: "",
      folderPath: "",
      grantLine: "",
      says: [],
      target: display,
      targetLabel: "",
      facts: [],
      notable: [],
      warnings: [],
      allowLabel: "Run once",
      refuseLabel: "Don't run",
    }),
    notify: (_view, { approval }) => void notified.push(approval.requestId),
    tall,
    elapsed: () => Date.now(),
  });
  const asks = (id: string, choices?: Parameters<typeof places.ask>[2]) => {
    const takeBack = new AbortController();
    return { takeBack, answer: places.ask(request(id), takeBack.signal, choices) };
  };
  const drawnOf = (command: string) =>
    (fake.views as View[]).findLast(({ webContents }) =>
      webContents.ran.some((script) => script.includes(command)),
    );
  const press = (view: View | undefined, answer: string) => {
    const shown = /showAsk\("([^"]+)"/.exec(view?.webContents.ran.join("\n") ?? "")?.[1];
    view?.webContents.emit(
      "page-title-updated",
      { preventDefault: () => {} },
      `gram-ask:${shown}:${answer}:1`,
    );
  };
  return { host, places, tall, notified, asks, view: () => drawnOf("npm test"), press };
};

/** The page is told of the pointer at a point of its window, whose content starts at 300, 50. */
const pointAt = (host: BrowserWindow, type: string, { x, y }: { x: number; y: number }) =>
  (host.webContents as unknown as EventEmitter).emit(
    "before-mouse-event",
    {},
    { type, x: 3, y: 3, globalX: 300 + x, globalY: 50 + y },
  );

type World = ReturnType<typeof world>;

const settled = async <A>(answer: Promise<A>) => {
  const open = Symbol("open");
  await vi.advanceTimersByTimeAsync(0);
  const first = await Promise.race([answer, Promise.resolve(open)]);
  return first === open ? "waits" : first;
};

beforeEach(() => {
  vi.useFakeTimers();
  fake.views.length = 0;
  fake.windows.length = 0;
  fake.height = 200;
});
afterEach(() => void vi.useRealTimers());

describe("the place a page keeps for an ask", () => {
  it("holds the ask, drawn by the app, and a yes counts after a second in it", async () => {
    const w = world();
    const { answer } = w.asks("r1");
    expect(w.notified).toEqual(["r1"]);
    expect(await w.places.place("r1", BOX)).toBe(200);
    const view = w.view()!;
    expect([view.visible, view.bounds]).toEqual([true, BOX]);
    expect(view.options.webPreferences).toMatchObject({ sandbox: true, partition: "gram-ask" });
    w.press(view, "allow");
    expect(await settled(answer)).toBe("waits");
    await vi.advanceTimersByTimeAsync(ASK_ARM_MS);
    w.press(view, "allow");
    expect(await answer).toEqual({ allowed: true, hash: "hash of r1" });
    expect([view.webContents.closed, w.host.children, w.places.waiting()]).toEqual([true, [], 0]);
  });

  it("tells the page how tall it is and that it is there, and nothing of any other", async () => {
    const w = world();
    w.asks("r1");
    expect(await w.places.place("r-of-another", BOX)).toBeUndefined();
    expect(await w.places.place("r1", null)).toBe(0);
    expect(await w.places.place("r1", BOX)).toBe(200);
    w.view()!.webContents.emit(
      "page-title-updated",
      { preventDefault: () => {} },
      `gram-ask-size:${/showAsk\("([^"]+)"/.exec(w.view()!.webContents.ran.join())![1]}:320:2`,
    );
    expect(w.tall.mock.calls).toEqual([["r1", 320]]);
  });

  it.each<[string, (w: World) => unknown]>([
    ["its place moves", (w) => w.places.place("r1", { ...BOX, y: 140 })],
    [
      "it was away",
      async (w) => {
        await w.places.place("r1", null);
        expect(w.view()!.visible).toBe(false);
        await w.places.place("r1", BOX);
      },
    ],
    ["its window comes to the front", (w) => w.host.emit("focus")],
    ["its window moves", (w) => w.host.emit("move")],
    // The page has the pointer over the ask: something of the page's lies there, or just did.
    ["the page is pressed over it", (w) => pointAt(w.host, "mouseDown", { x: 60, y: 160 })],
    ["the page is pointed at over it", (w) => pointAt(w.host, "mouseMove", { x: 739, y: 299 })],
  ])("starts its second again when %s", async (_when, happens) => {
    const w = world();
    const { answer } = w.asks("r1");
    await w.places.place("r1", BOX);
    await vi.advanceTimersByTimeAsync(ASK_ARM_MS - 100);
    await w.places.place("r1", BOX);
    await vi.advanceTimersByTimeAsync(200);
    await happens(w);
    await vi.advanceTimersByTimeAsync(ASK_ARM_MS - 1);
    expect(w.view()!.visible).toBe(true);
    w.press(w.view(), "allow");
    expect(await settled(answer)).toBe("waits");
    await vi.advanceTimersByTimeAsync(1);
    w.press(w.view(), "allow");
    expect(await answer).toMatchObject({ allowed: true });
  });

  it("counts its second on while the pointer is elsewhere on the page, or leaves it", async () => {
    const w = world();
    const { answer } = w.asks("r1");
    await w.places.place("r1", BOX);
    await vi.advanceTimersByTimeAsync(ASK_ARM_MS);
    pointAt(w.host, "mouseDown", { x: 60, y: 99 });
    pointAt(w.host, "mouseMove", { x: 740, y: 160 });
    pointAt(w.host, "mouseLeave", { x: 60, y: 160 });
    w.press(w.view(), "allow");
    expect(await answer).toMatchObject({ allowed: true });
  });

  it("lets the place go when its window changes size, until the page says it again", async () => {
    const w = world();
    const { answer } = w.asks("r1");
    await w.places.place("r1", BOX);
    await vi.advanceTimersByTimeAsync(ASK_ARM_MS);
    w.host.emit("resize");
    expect(w.view()!.visible).toBe(false);
    w.press(w.view(), "allow");
    expect(await settled(answer)).toBe("waits");
    await w.places.place("r1", BOX);
    expect(w.view()!.visible).toBe(true);
    w.press(w.view(), "allow");
    expect(await settled(answer)).toBe("waits");
  });

  it("refuses a second request by the id of one that waits, which stays as it was", async () => {
    const w = world();
    const first = w.asks("r1");
    await w.places.place("r1", BOX);
    expect(await w.asks("r1").answer).toEqual({ allowed: false });
    expect(w.places.waiting()).toBe(1);
    await vi.advanceTimersByTimeAsync(ASK_ARM_MS);
    w.press(w.view(), "allow");
    expect(await first.answer).toMatchObject({ allowed: true });
    const { answer } = w.asks("r1");
    expect(await settled(answer)).toBe("waits");
  });

  it("goes out of sight once the page stops saying where its place is", async () => {
    const w = world();
    const { answer } = w.asks("r1");
    await w.places.place("r1", BOX);
    await vi.advanceTimersByTimeAsync(PLACE_HOLDS_MS - 100);
    expect(w.view()!.visible).toBe(true);
    await vi.advanceTimersByTimeAsync(PLACE_HOLDS_MS);
    expect(w.view()!.visible).toBe(false);
    expect(await settled(answer)).toBe("waits");
  });

  it.each([
    ["too narrow", { ...BOX, width: 200 }],
    ["outside the window", { ...BOX, x: 5_000 }],
    ["no box", { x: "40" }],
    ["too low to read", { ...BOX, height: 20 }],
  ])("draws nothing in a place that is %s", async (_what, box) => {
    const w = world();
    w.asks("r1");
    await w.places.place("r1", box);
    expect((fake.views as View[]).some(({ visible }) => visible)).toBe(false);
  });

  it("shows one at a time, the oldest first, and the next with a second of its own", async () => {
    const w = world();
    const first = w.asks("r1");
    const second = w.asks("r2");
    await w.places.place("r1", BOX);
    await w.places.place("r2", { ...BOX, y: 400 });
    const [one, two] = w.host.children as [View, View];
    expect([one.visible, two.visible]).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(ASK_ARM_MS);
    w.press(two, "allow");
    w.press(two, "refuse");
    expect(await settled(second.answer)).toBe("waits");
    await w.places.place("r1", BOX);
    await w.places.place("r2", { ...BOX, y: 400 });
    w.press(one, "refuse");
    expect(await first.answer).toEqual({ allowed: false });
    expect(two.visible).toBe(true);
    w.press(two, "allow");
    expect(await settled(second.answer)).toBe("waits");
  });

  it("is let go when the server takes it back, and refused when its view crashes", async () => {
    const w = world();
    const taken = w.asks("r1");
    await w.places.place("r1", BOX);
    taken.takeBack.abort();
    expect(await taken.answer).toEqual({ allowed: false });
    expect(w.host.children).toEqual([]);
    const crashed = w.asks("r2");
    await w.places.place("r2", BOX);
    w.view()!.webContents.emit("render-process-gone");
    expect(await crashed.answer).toEqual({ allowed: false });
  });

  it("takes the focus only as the app moves it there, and gives it back with Escape", async () => {
    const w = world();
    expect(w.places.focus()).toBe(false);
    w.asks("r1");
    expect(w.places.focus()).toBe(false);
    await w.places.place("r1", BOX);
    const { webContents } = w.view()!;
    expect(webContents.focused).toBe(false);
    expect(w.places.focus()).toBe(true);
    expect(webContents.focused).toBe(true);
    expect(webContents.ran.at(-1)).toBe("window.rearmAsk()");
    webContents.emit(
      "before-input-event",
      { preventDefault: () => {} },
      { type: "keyDown", key: "Escape" },
    );
    expect((w.host.webContents as unknown as { focused: boolean }).focused).toBe(true);
  });

  it("reaches an ask whose page keeps no place, in a window of the app's own", async () => {
    const w = world();
    const { answer } = w.asks("r1");
    await w.places.place("r1", BOX);
    expect(w.host.children).toHaveLength(1);
    w.places.openApart();
    await vi.advanceTimersByTimeAsync(0);
    expect(await w.places.place("r1", BOX)).toBeUndefined();
    expect(w.host.children).toEqual([]);
    const apart = { webContents: (fake.windows as View[]).at(-1)!.webContents } as View;
    w.press(apart, "allow");
    expect(await settled(answer)).toBe("waits");
    await vi.advanceTimersByTimeAsync(ASK_ARM_MS);
    w.press(apart, "allow");
    expect(await answer).toMatchObject({ allowed: true });
  });

  it("opens no such window while the app quits, and does again once the quit is called off", async () => {
    const w = world();
    app.emit("before-quit");
    const { answer } = w.asks("r1");
    w.places.openApart();
    expect(await settled(answer)).toBe("waits");
    expect(fake.windows).toEqual([w.host]);
    expect(await w.places.place("r1", BOX)).toBe(200);

    w.places.stayed();
    w.places.openApart();
    expect(await settled(answer)).toBe("waits");
    const apart = { webContents: (fake.windows as View[]).at(-1)!.webContents } as View;
    await vi.advanceTimersByTimeAsync(ASK_ARM_MS);
    w.press(apart, "allow");
    expect(await answer).toMatchObject({ allowed: true });

    app.emit("before-quit");
    const again = w.asks("r2");
    (fake.windows as BrowserWindow[]).at(-1)!.destroy();
    w.places.openApart();
    expect(await settled(again.answer)).toBe("waits");
    expect(fake.windows).toHaveLength(2);
    w.places.close();
    expect(await again.answer).toEqual({ allowed: false });
  });
});
