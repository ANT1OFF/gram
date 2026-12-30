// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  makeDeviceAskPlaces,
  type PlaceState,
  SAY_AGAIN_MS,
  STILL_MS,
  wholeBox,
} from "./device-ask-places";

type Box = { x: number; y: number; width: number; height: number } | null;
const BOX = { x: 10, y: 20, width: 600, height: 190 };

const world = (heights: Record<string, number | null> = { r1: 200, r2: 210 }) => {
  const boxes = new Map<HTMLElement, Box>();
  const said: Array<[string, Box]> = [];
  let tall: ((ask: { requestId: string; height: number }) => void) | undefined;
  const site = {
    keys: "mod+shift+j",
    keepsPlaces: () => {},
    place: async (requestId: string, box: Box) => {
      said.push([requestId, box]);
      return heights[requestId] ?? null;
    },
    onTall: (told: typeof tall) => {
      tall = told;
      return () => {
        tall = undefined;
      };
    },
  };
  const places = makeDeviceAskPlaces(site, (element) => boxes.get(element) ?? null, Date.now);
  const card = (requestId: string, box: Box) => {
    const element = document.createElement("div");
    boxes.set(element, box);
    const states: PlaceState[] = [];
    const release = places.keep(requestId, element, (state) => void states.push(state));
    return { release, states, moves: (to: Box) => void boxes.set(element, to) };
  };
  return { said, card, tall: () => tall };
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const passes = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("the place a page keeps", () => {
  it("is said once it kept still, and again while it stays", async () => {
    const w = world();
    const one = w.card("r1", BOX);
    expect(w.said).toEqual([["r1", null]]);
    await passes(STILL_MS - 60);
    expect(w.said).toHaveLength(1);
    await passes(120);
    expect(w.said.at(-1)).toEqual(["r1", BOX]);
    expect(one.states.at(-1)).toEqual({ here: true, height: 200, waits: false });
    const before = w.said.length;
    await passes(SAY_AGAIN_MS * 2 + 100);
    expect(w.said.length).toBe(before + 2);
  });

  it("is taken back at once when it moves or goes out of sight, and at the end", async () => {
    const w = world();
    const one = w.card("r1", BOX);
    await passes(300);
    one.moves({ ...BOX, y: 60 });
    window.dispatchEvent(new Event("scroll"));
    expect(w.said.at(-1)).toEqual(["r1", null]);
    await passes(300);
    expect(w.said.at(-1)).toEqual(["r1", { ...BOX, y: 60 }]);
    one.moves(null);
    await passes(60);
    expect(w.said.at(-1)).toEqual(["r1", null]);
    one.moves(BOX);
    await passes(300);
    one.release();
    expect(w.said.at(-1)).toEqual(["r1", null]);
    const { length } = w.said;
    await passes(2_000);
    expect([w.said.length, w.tall()]).toEqual([length, undefined]);
  });

  it("is said for the oldest request alone, and then for the next", async () => {
    const w = world();
    const one = w.card("r1", BOX);
    const two = w.card("r2", { ...BOX, y: 300 });
    await passes(300);
    expect(w.said.filter(([id, box]) => id === "r2" && box !== null)).toEqual([]);
    expect(two.states.at(-1)?.waits).toBe(true);
    one.release();
    await passes(300);
    expect(w.said.at(-1)).toEqual(["r2", { ...BOX, y: 300 }]);
    expect(two.states.at(-1)?.waits).toBe(false);
  });

  it("is one for a request drawn twice, and never told in turns", async () => {
    const w = world();
    w.card("r1", BOX);
    w.card("r1", { ...BOX, y: 400 });
    await passes(2_000);
    const boxes = new Set(w.said.flatMap(([, box]) => (box === null ? [] : [box.y])));
    expect([...boxes]).toEqual([400]);
  });

  it("isn't kept for what another computer asks, which leaves room for this one's", async () => {
    const w = world({ r1: null, r2: 210 });
    const one = w.card("r1", BOX);
    w.card("r2", { ...BOX, y: 300 });
    await passes(300);
    expect(one.states.at(-1)?.here).toBe(false);
    expect(w.said.at(-1)).toEqual(["r2", { ...BOX, y: 300 }]);
  });

  it("follows how tall the app says the ask is", async () => {
    const w = world();
    const one = w.card("r1", BOX);
    await passes(300);
    w.tall()?.({ requestId: "r1", height: 320 });
    w.tall()?.({ requestId: "another", height: 90 });
    expect(one.states.at(-1)?.height).toBe(320);
  });
});

const element = (rect: Partial<DOMRect>, top: (own: HTMLElement) => Element | null) => {
  const own = document.createElement("div");
  document.body.append(own);
  own.getBoundingClientRect = () =>
    ({
      x: 10,
      y: 20,
      left: 10,
      top: 20,
      width: 300,
      height: 100,
      right: 310,
      bottom: 120,
      ...rect,
    }) as DOMRect;
  document.elementFromPoint = () => top(own);
  vi.stubGlobal("getComputedStyle", () => ({ overflowX: "visible", overflowY: "visible" }));
  return own;
};

describe("a box whole in sight", () => {
  it("is its rectangle, and nothing while a part is outside or covered", () => {
    expect(wholeBox(element({}, (own) => own))).toEqual({ x: 10, y: 20, width: 300, height: 100 });
    expect(wholeBox(element({ top: -30 }, (own) => own))).toBeNull();
    expect(wholeBox(element({ bottom: 9_999 }, (own) => own))).toBeNull();
    expect(wholeBox(element({}, () => document.createElement("dialog")))).toBeNull();
    const hidden = element({}, (own) => own);
    hidden.hidden = true;
    expect(wholeBox(hidden)).toBeNull();
  });

  it("is nothing while what scrolls around it cuts a part off", () => {
    const list = element({ top: 60, y: 60, bottom: 400, right: 400 }, (own) => own);
    const own = element({}, (its) => its);
    list.append(own);
    const clips = (overflowY: string) =>
      vi.stubGlobal("getComputedStyle", (of: HTMLElement) => ({
        overflowX: "visible",
        overflowY: of === list ? overflowY : "visible",
      }));
    clips("visible");
    expect(wholeBox(own)).not.toBeNull();
    clips("auto");
    expect(wholeBox(own)).toBeNull();
  });
});
