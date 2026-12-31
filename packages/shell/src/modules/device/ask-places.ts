import { type BrowserWindow, WebContentsView } from "electron";
import {
  askWebPreferences,
  drawAsk,
  focusAsk,
  guardAskContents,
  rearmAsk,
  whenPointedAt,
} from "./ask-contents.ts";
import type { AskCardOptions } from "./ask-card.ts";
import { ASK_ARM_MS, askPage, type AskPageAnswer, saysYes } from "./ask-page.ts";
import { type AskChoice, type AskQueue, type AskSurface, makeAskQueue } from "./ask-queue.ts";
import type { AskView } from "./ask-view.ts";
import { makeAskWindow } from "./ask-window.ts";
import type { AskAnswer, AskRequest } from "./gate.ts";
import { type PaneRect, paneBoundsOf } from "./site-pane-bounds.ts";

/** How long a page's word on a place holds: it says it again meanwhile, and one gone quiet has none. */
export const PLACE_HOLDS_MS = 1_500;
/** The narrowest place an ask is drawn in, in the window's points. */
export const PLACE_NARROWEST = 260;
const LEAST_HEIGHT = 120;
const TALLEST_OF_WINDOW = 0.8;

export interface AskPlacesOptions extends Omit<AskCardOptions, "answered" | "gone"> {
  readonly view: (request: AskRequest) => AskView;
  /** Tells the person of a request that waits, without taking their focus. */
  readonly notify: (view: AskView, request: AskRequest) => void;
  /** What a page is told of an ask it keeps a place for: only how tall it wants to be. */
  readonly tall: (requestId: string, height: number) => void;
  readonly elapsed: () => number;
  /** Something changed in what waits. */
  readonly changed?: () => void;
}

export interface AskPlaces {
  /**
   * Waits for the person's answer to one request, in the place a page keeps for it. One with the id
   * of a request that still waits is a no: a place is told by that id alone.
   */
  readonly ask: (
    request: AskRequest,
    withdrawn: AbortSignal,
    choices?: ReadonlyArray<AskChoice>,
  ) => Promise<AskAnswer>;
  /**
   * What the window's page says of the place it keeps for a request: its box, whole in sight and
   * still, or nothing while it isn't. Answers how tall the ask wants to be at that width, in the
   * page's own pixels, and `undefined` where no such request waits here. That is all a page learns.
   */
  readonly place: (requestId: string, place: unknown) => Promise<number | undefined>;
  /** Moves the focus into the ask in sight, for the person's own shortcut. Whether there was one. */
  readonly focus: () => boolean;
  /**
   * Draws the oldest request in a window of the app's own, wherever its page is. While the app
   * quits it does nothing, and the request waits on.
   */
  readonly openApart: () => void;
  readonly waiting: () => number;
  /** A quit was called off, so `openApart` has a window again. */
  readonly stayed: () => void;
  readonly close: () => void;
}

interface Drawn {
  readonly host: BrowserWindow;
  readonly view: WebContentsView;
  readonly ready: Promise<void>;
  height: number;
  visible: boolean;
}

interface Item {
  readonly id: string;
  readonly queue: AskQueue;
  ask: { readonly show: string; readonly view: AskView } | undefined;
  place: PaneRect | undefined;
  saidAt: number;
  steadyAt: number;
  drawn: Drawn | undefined;
  apart: boolean;
}

const roomIn = (host: BrowserWindow) => {
  const [width = 0, height = 0] = host.getContentSize();
  return { width, height };
};

const tallIn = (host: BrowserWindow, height: number) => {
  const most = roomIn(host).height * TALLEST_OF_WINDOW;
  const zoom = host.webContents.getZoomFactor();
  return Math.ceil(Math.min(most, Math.max(LEAST_HEIGHT, height)) / (zoom > 0 ? zoom : 1));
};

const sameBox = (a: Electron.Rectangle, b: PaneRect) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/**
 * The asks a thread's page keeps a place for: each drawn as a card over that place, a view the main
 * process lays over the page with a renderer and a session of its own, as `makeAskCard`'s is. The
 * page can't read it, click it, give it the focus or draw over it itself. It only says where the place
 * is, and learns how tall the ask is and that it is there.
 *
 * One is in sight at a time, the oldest that has a place. It is drawn only while its place is whole
 * and still, by the page's own word said again and again, and each time it comes back or moves its
 * full second starts again (`makeAskQueue`, one for each ask, holds everything else). What the system
 * draws for the page, such as an open list of choices, does lie over the ask. The pointer is then the
 * page's there, which it never is over an ask in sight, so that starts the second again too. An ask whose
 * thread isn't on screen waits unseen, and runs out as any other; `openApart` always reaches it.
 */
export const makeAskPlaces = (options: AskPlacesOptions): AskPlaces => {
  const { elapsed } = options;
  const items = new Map<string, Item>();
  let ticking: NodeJS.Timeout | undefined;

  const steady = (item: Item) => {
    item.steadyAt = elapsed();
    const contents = item.drawn?.view.webContents;
    if (contents !== undefined && !contents.isDestroyed()) rearmAsk(contents);
  };

  const answered = (item: Item) => (show: string, answer: AskPageAnswer) => {
    const inSight = item.apart || item.drawn?.visible === true;
    if (!inSight || (saysYes(answer) && elapsed() - item.steadyAt < ASK_ARM_MS)) return;
    item.queue.answered(show, answer);
  };

  let apartOf: Item | undefined;
  const apart = makeAskWindow({
    colors: () => options.colors({}),
    answered: (show, answer) => {
      if (apartOf !== undefined) answered(apartOf)(show, answer);
    },
    gone: (show) => {
      const item = apartOf;
      apartOf = undefined;
      item?.queue.gone(show);
    },
    ...(options.partition === undefined ? {} : { partition: options.partition }),
  });

  const undraw = (item: Item) => {
    const { drawn } = item;
    item.drawn = undefined;
    if (drawn === undefined) return;
    const { host, view } = drawn;
    const contents = view.webContents;
    const hadFocus = !contents.isDestroyed() && contents.isFocused();
    if (!host.isDestroyed()) {
      host.contentView.removeChildView(view);
      if (hadFocus) host.webContents.focus();
    }
    if (!contents.isDestroyed()) contents.close();
  };

  const inPlace = (item: Item) =>
    item.place !== undefined && !item.apart && elapsed() - item.saidAt < PLACE_HOLDS_MS;

  const refresh = () => {
    const inSight = [...items.values()].find((item) => item.drawn !== undefined && inPlace(item));
    for (const item of items.values()) {
      const { drawn, place } = item;
      if (drawn === undefined || drawn.host.isDestroyed()) continue;
      if (item !== inSight || place === undefined) {
        if (!drawn.visible) continue;
        drawn.visible = false;
        const contents = drawn.view.webContents;
        if (!contents.isDestroyed() && contents.isFocused()) drawn.host.webContents.focus();
        drawn.view.setVisible(false);
        continue;
      }
      const moved = !sameBox(drawn.view.getBounds(), place);
      if (moved) drawn.view.setBounds(place);
      if (!drawn.visible) drawn.view.setVisible(true);
      if (moved || !drawn.visible) steady(item);
      drawn.visible = true;
    }
    const watched = [...items.values()].some(({ drawn }) => drawn?.visible === true);
    if (watched) ticking ??= setInterval(refresh, PLACE_HOLDS_MS / 3);
    else {
      clearInterval(ticking);
      ticking = undefined;
    }
  };

  const draw = async (item: Item, host: BrowserWindow, width: number): Promise<void> => {
    if (item.drawn?.host === host && !host.isDestroyed()) return item.drawn.ready;
    undraw(item);
    const { ask } = item;
    if (ask === undefined) return;
    const look = await options.look(host).catch(() => ({}));
    if (items.get(item.id) !== item || item.drawn !== undefined || host.isDestroyed()) return;
    const colors = options.colors(look);
    const view = new WebContentsView({
      webPreferences: askWebPreferences(options.partition ?? "gram-ask"),
    });
    view.setVisible(false);
    view.setBorderRadius(16);
    view.setBackgroundColor(colors.background);
    view.setBounds({ x: 0, y: 0, width, height: LEAST_HEIGHT });
    const contents = view.webContents;
    const gone = () => {
      if (item.drawn?.view === view) item.queue.gone(ask.show);
    };
    const loaded = guardAskContents(contents, {
      answered: answered(item),
      resized: (show, height) => {
        if (show !== ask.show || item.drawn?.view !== view) return;
        item.drawn.height = height;
        options.tall(item.id, tallIn(host, height));
      },
      left: () => host.webContents.focus(),
      end: gone,
    });
    const drawn: Drawn = {
      host,
      view,
      height: 0,
      visible: false,
      ready: loaded.then(async () => {
        drawn.height = await drawAsk(contents, ask.show, ask.view);
      }),
    };
    item.drawn = drawn;
    host.contentView.addChildView(view);
    void contents
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(askPage(colors))}`)
      .catch(() => undefined);
    return drawn.ready;
  };

  const drop = (item: Item) => {
    if (items.get(item.id) === item) items.delete(item.id);
    if (apartOf === item) {
      apartOf = undefined;
      apart.hide();
    }
    undraw(item);
    refresh();
    options.changed?.();
  };

  const steadied = new WeakSet<BrowserWindow>();
  const cameBack = () => {
    for (const item of items.values()) if (item.drawn?.visible === true) steady(item);
  };
  const follow = (host: BrowserWindow) => {
    if (steadied.has(host)) return;
    steadied.add(host);
    host.on("move", cameBack);
    host.on("show", cameBack);
    host.on("restore", cameBack);
    host.on("focus", cameBack);
    whenPointedAt(host, (at) => {
      const covered = [...items.values()].find(
        ({ drawn }) => drawn?.visible === true && drawn.host === host && at(drawn.view),
      );
      if (covered !== undefined) steady(covered);
    });
    host.on("resize", () => {
      for (const item of items.values()) item.place = undefined;
      refresh();
    });
  };

  return {
    ask: (request, withdrawn, choices) => {
      const id = request.approval.requestId;
      if (items.has(id)) return Promise.resolve({ allowed: false });
      const surface: AskSurface = {
        show: async (show, view) => {
          item.ask = { show, view };
        },
        withdraw: () => drop(item),
        again: () => steady(item),
        hide: () => undefined,
      };
      const item: Item = {
        id,
        queue: makeAskQueue({
          surface,
          view: options.view,
          notify: (view) => options.notify(view, request),
          elapsed,
        }),
        ask: undefined,
        place: undefined,
        saidAt: -Infinity,
        steadyAt: elapsed(),
        drawn: undefined,
        apart: false,
      };
      items.set(id, item);
      options.changed?.();
      return item.queue.ask(request, withdrawn, choices).finally(() => drop(item));
    },
    place: async (requestId, place) => {
      const item = items.get(requestId);
      const host = options.host();
      if (item === undefined || item.apart || host === undefined || host.isDestroyed())
        return undefined;
      follow(host);
      const zoom = host.webContents.getZoomFactor();
      const room = roomIn(host);
      const box = place === null ? undefined : paneBoundsOf(place, zoom, room);
      const wide = box !== undefined && box.width >= PLACE_NARROWEST ? box : undefined;
      if (wide !== undefined) await draw(item, host, wide.width).catch(() => undefined);
      if (items.get(requestId) !== item) return undefined;
      const { drawn } = item;
      item.place =
        wide !== undefined &&
        drawn !== undefined &&
        wide.height >= Math.min(drawn.height, LEAST_HEIGHT)
          ? wide
          : undefined;
      item.saidAt = elapsed();
      refresh();
      return drawn === undefined || drawn.height === 0 ? 0 : tallIn(host, drawn.height);
    },
    focus: () => {
      const item = [...items.values()].find(({ drawn }) => drawn?.visible === true);
      const contents = item?.drawn?.view.webContents;
      if (item === undefined || contents === undefined || contents.isDestroyed()) return false;
      contents.focus();
      focusAsk(contents);
      steady(item);
      return true;
    },
    openApart: () => {
      const item = apartOf ?? [...items.values()].find(({ ask }) => ask !== undefined);
      if (item?.ask === undefined || !apart.opens()) return;
      item.apart = true;
      apartOf = item;
      undraw(item);
      refresh();
      item.steadyAt = elapsed();
      const { show, view } = item.ask;
      void apart
        .show(show, view)
        .then(() => {
          item.steadyAt = elapsed();
        })
        .catch(() => item.queue.gone(show));
    },
    waiting: () => items.size,
    stayed: apart.stayed,
    close: () => {
      for (const item of items.values()) item.queue.close();
      apart.hide();
      clearInterval(ticking);
      ticking = undefined;
    },
  };
};
