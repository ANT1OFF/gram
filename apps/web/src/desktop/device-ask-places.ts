import type { HostedSiteAsks } from "@gram/contracts/desktop-bridge";

import { sleep } from "@/lib/sleep";

/** How long a place has to keep still before the app is told of it. */
export const STILL_MS = 150;
/** How often a place that stays is said again; the app lets go of one it stops hearing of. */
export const SAY_AGAIN_MS = 500;
const LOOK_MS = 50;
const INSET = 6;

/** What a card knows of its place. */
export interface PlaceState {
  /** Whether this computer is the one that asks, once it said so. */
  readonly here: boolean | undefined;
  readonly height: number | undefined;
  /** Another request of the page is answered first. */
  readonly waits: boolean;
}

interface Place {
  readonly element: HTMLElement;
  readonly told: (state: PlaceState) => void;
}

interface Asked {
  readonly places: Place[];
  state: PlaceState;
  box: string;
  since: number;
  said: "nothing" | "box";
  saidAt: number;
}

type Box = Parameters<HostedSiteAsks["place"]>[1];

const wholePixels = (rect: DOMRect) => ({
  x: Math.round(rect.x),
  y: Math.round(rect.y),
  width: Math.round(rect.width),
  height: Math.round(rect.height),
});

/**
 * The element's box while all of it is in sight: inside the window and everything that clips it, with
 * nothing of the page over it, such as a dialog or a menu, which the app's view would cover.
 */
export const wholeBox = (element: HTMLElement): Box => {
  if (document.visibilityState !== "visible" || !element.isConnected) return null;
  if (element.closest("[hidden], [inert]") !== null) return null;
  const rect = element.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  const inside = (clip: { top: number; left: number; bottom: number; right: number }) =>
    rect.top >= clip.top - 1 &&
    rect.left >= clip.left - 1 &&
    rect.bottom <= clip.bottom + 1 &&
    rect.right <= clip.right + 1;
  if (!inside({ top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth }))
    return null;
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return null;
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    if (!inside(node.getBoundingClientRect())) return null;
  }
  const across = [rect.left + INSET, rect.left + rect.width / 2, rect.right - INSET];
  const down = [rect.top + INSET, rect.top + rect.height / 2, rect.bottom - INSET];
  const covered = across.some((x) =>
    down.some((y) => {
      const top = document.elementFromPoint(x, y);
      return top === null || !element.contains(top);
    }),
  );
  return covered ? null : wholePixels(rect);
};

/**
 * Keeps the places of everything this computer asks on one page. One request has one place, the
 * newest card of it in sight, and one place at a time is said to the app: the oldest request's.
 */
export const makeDeviceAskPlaces = (
  site: HostedSiteAsks,
  boxOf: (element: HTMLElement) => Box = wholeBox,
  now: () => number = () => performance.now(),
) => {
  const asked = new Map<string, Asked>();
  let looking: object | undefined;
  let stopTall: (() => void) | undefined;

  const change = (each: Asked, next: Partial<PlaceState>) => {
    const state = { ...each.state, ...next };
    if (
      state.here === each.state.here &&
      state.height === each.state.height &&
      state.waits === each.state.waits
    )
      return;
    each.state = state;
    for (const place of each.places) place.told(state);
  };

  const say = (requestId: string, each: Asked, box: Box) => {
    each.said = box === null ? "nothing" : "box";
    each.saidAt = now();
    void site
      .place(requestId, box)
      .catch(() => null)
      .then((height) => {
        if (asked.get(requestId) !== each) return;
        if (height === null) change(each, { here: false });
        else change(each, { here: true, ...(height > 0 ? { height } : {}) });
      });
  };

  const look = () => {
    let taken = false;
    for (const [requestId, each] of asked) {
      const box: Box =
        taken || each.state.here === false
          ? null
          : each.places.reduceRight<Box>((found, { element }) => found ?? boxOf(element), null);
      change(each, { waits: taken });
      const drawn = JSON.stringify(box);
      if (drawn !== each.box) {
        each.box = drawn;
        each.since = now();
        if (each.said === "box") say(requestId, each, null);
      } else if (
        box !== null &&
        now() - each.since >= STILL_MS &&
        (each.said === "nothing" || now() - each.saidAt >= SAY_AGAIN_MS)
      )
        say(requestId, each, box);
      taken ||= box !== null;
    }
  };

  const lookOn = async (mine: object) => {
    // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- `stop` lets go of `looking` while this sleeps
    while (looking === mine) {
      look();
      await sleep(LOOK_MS);
    }
  };

  const start = () => {
    if (looking !== undefined) return;
    looking = {};
    void lookOn(looking);
    window.addEventListener("scroll", look, { capture: true, passive: true });
    window.addEventListener("resize", look);
    stopTall = site.onTall(({ requestId, height }) => {
      const each = asked.get(requestId);
      if (each !== undefined && height > 0) change(each, { height });
    });
  };
  const stop = () => {
    looking = undefined;
    window.removeEventListener("scroll", look, { capture: true });
    window.removeEventListener("resize", look);
    stopTall?.();
    stopTall = undefined;
  };

  return {
    /** Keeps `element` as the place of `requestId` until the answer is called. */
    keep: (requestId: string, element: HTMLElement, told: Place["told"]): (() => void) => {
      const known = asked.get(requestId);
      const each: Asked = known ?? {
        places: [],
        state: { here: undefined, height: undefined, waits: false },
        box: "null",
        since: now(),
        said: "nothing",
        saidAt: -Infinity,
      };
      const place = { element, told };
      each.places.push(place);
      if (known === undefined) {
        asked.set(requestId, each);
        say(requestId, each, null);
      } else told(each.state);
      start();
      return () => {
        each.places.splice(each.places.indexOf(place), 1);
        if (each.places.length > 0) return;
        if (asked.get(requestId) === each) asked.delete(requestId);
        if (each.said === "box") void site.place(requestId, null).catch(() => null);
        if (asked.size === 0) stop();
      };
    },
  };
};

type Places = ReturnType<typeof makeDeviceAskPlaces>;
const kept = new WeakMap<HostedSiteAsks, Places>();

/** This page's places, one set for each app window's bridge. */
export const deviceAskPlaces = (site: HostedSiteAsks): Places => {
  const places = kept.get(site) ?? makeDeviceAskPlaces(site);
  kept.set(site, places);
  return places;
};
