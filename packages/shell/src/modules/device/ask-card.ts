import { type BrowserWindow, WebContentsView } from "electron";
import { askCardBounds, fitsAbove } from "./ask-card-bounds.ts";
import {
  askWebPreferences,
  drawAsk,
  guardAskContents,
  rearmAsk,
  whenPointedAt,
  withdrawAsk,
} from "./ask-contents.ts";
import { ASK_ARM_MS, type AskColors, askPage, type AskPageAnswer, saysYes } from "./ask-page.ts";
import type { AskSurface } from "./ask-queue.ts";
import type { AskView } from "./ask-view.ts";
import { type AskWindowOptions, makeAskWindow } from "./ask-window.ts";
import { type PaneRect, paneBoundsOf } from "./site-pane-bounds.ts";

/** What the window's page says of itself, all of it unchecked. */
export interface AskLook {
  /** Its prompt box, in its own CSS pixels. */
  readonly prompt?: unknown;
  readonly palette?: unknown;
  readonly mode?: unknown;
}

export interface AskCardOptions extends Omit<AskWindowOptions, "colors"> {
  /** The app's window, when it has one. */
  readonly host: () => BrowserWindow | undefined;
  /** Asks the window's page how it looks. Nothing it answers can do more than place and tint. */
  readonly look: (host: BrowserWindow) => Promise<AskLook>;
  readonly colors: (look: AskLook) => AskColors;
  /** A clock that only goes forward. */
  readonly elapsed?: () => number;
}

interface Card {
  readonly host: BrowserWindow;
  readonly view: WebContentsView;
  readonly show: string;
  readonly drawn: AskView;
  dockAbove: PaneRect | undefined;
  contentHeight: number | undefined;
  readonly letGo: () => void;
}

const NO_LOOK: AskLook = {};

const roomIn = (host: BrowserWindow) => {
  const [width = 0, height = 0] = host.getContentSize();
  return { width, height };
};

const promptIn = (host: BrowserWindow, said: AskLook) =>
  paneBoundsOf(said.prompt, host.webContents.getZoomFactor(), roomIn(host));

/**
 * The ask, drawn as a card inside the app's window: a view the main process lays over the window's
 * page, with a renderer and a session of its own. The page below can't read it, draw over it,
 * click it or take it away, and is told nothing of it. Where the card goes and which of the app's
 * palettes it wears come from the page, asked as the card is shown and as the window changes size, and
 * are held to bounds and names the app knows (`askCardBounds`, `colors`). It never takes the focus. A yes counts only once the card
 * and its window have kept still for a full second.
 *
 * Without a window, or in one with no room for a card, the ask gets a window of its own
 * (`makeAskWindow`). The host window closing takes its ask with it, as refused.
 */
export const makeAskCard = (options: AskCardOptions): AskSurface => {
  const elapsed = options.elapsed ?? (() => performance.now());
  let card: Card | undefined;
  let look = NO_LOOK;
  let steadyAt = 0;
  let turn = 0;

  const answered = (show: string, answer: AskPageAnswer) => {
    if (saysYes(answer) && elapsed() - steadyAt < ASK_ARM_MS) return;
    options.answered(show, answer);
  };
  const apart = makeAskWindow({
    colors: () => options.colors(look),
    answered,
    gone: options.gone,
    ...(options.partition === undefined ? {} : { partition: options.partition }),
  });

  const steady = (shown: Card) => {
    steadyAt = elapsed();
    if (!shown.view.webContents.isDestroyed()) rearmAsk(shown.view.webContents);
  };

  const drop = (shown: Card) => {
    if (card === shown) card = undefined;
    shown.letGo();
    const { host, view } = shown;
    const contents = view.webContents;
    const hadFocus = !contents.isDestroyed() && contents.isFocused();
    if (!host.isDestroyed()) {
      host.contentView.removeChildView(view);
      if (hadFocus) host.webContents.focus();
    }
    if (!contents.isDestroyed()) contents.close();
  };

  const place = (shown: Card): boolean => {
    const { contentHeight = 0 } = shown;
    if (shown.dockAbove !== undefined && !fitsAbove(shown.dockAbove, contentHeight))
      shown.dockAbove = undefined;
    const wanted = shown.contentHeight ?? Number.MAX_SAFE_INTEGER;
    const bounds = askCardBounds(roomIn(shown.host), shown.dockAbove, wanted);
    if (bounds === undefined) return false;
    const now = shown.view.getBounds();
    if (
      now.x === bounds.x &&
      now.y === bounds.y &&
      now.width === bounds.width &&
      now.height === bounds.height
    )
      return true;
    shown.view.setBounds(bounds);
    steady(shown);
    return true;
  };

  const showApart = (show: string, view: AskView) => {
    steadyAt = elapsed();
    return apart.show(show, view);
  };

  const showCard = async (host: BrowserWindow, show: string, drawn: AskView): Promise<void> => {
    const view = new WebContentsView({
      webPreferences: askWebPreferences(options.partition ?? "gram-ask"),
    });
    const contents = view.webContents;
    view.setVisible(false);
    view.setBorderRadius(16);
    const colors = options.colors(look);
    view.setBackgroundColor(colors.background);
    let shown: Card;
    const gone = () => {
      if (card !== shown) return;
      drop(shown);
      options.gone(show);
    };
    const resized = () => {
      if (card !== shown || place(shown)) return;
      drop(shown);
      void showApart(show, drawn).catch(() => options.gone(show));
    };
    const cameBack = () => steady(shown);
    const hostResized = () => {
      steady(shown);
      resized();
      void options
        .look(host)
        .catch(() => NO_LOOK)
        .then((said) => {
          if (card !== shown) return;
          shown.dockAbove = promptIn(host, said);
          resized();
        });
    };
    host.on("resize", hostResized);
    host.on("move", cameBack);
    host.on("show", cameBack);
    host.on("restore", cameBack);
    host.on("focus", cameBack);
    host.once("closed", gone);
    const letPointerGo = whenPointedAt(host, (at) => {
      if (view.getVisible() && at(view)) steady(shown);
    });
    shown = {
      host,
      view,
      show,
      drawn,
      dockAbove: promptIn(host, look),
      contentHeight: undefined,
      letGo: () => {
        host.off("resize", hostResized);
        host.off("move", cameBack);
        host.off("show", cameBack);
        host.off("restore", cameBack);
        host.off("focus", cameBack);
        host.off("closed", gone);
        letPointerGo();
      },
    };
    card = shown;
    host.contentView.addChildView(view);
    place(shown);
    const ready = guardAskContents(contents, {
      answered,
      resized: (of, height) => {
        if (card !== shown || of !== show) return;
        shown.contentHeight = height;
        resized();
      },
      end: gone,
    });
    void contents
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(askPage(colors))}`)
      .catch(() => undefined);
    await ready;
    if (card !== shown) return;
    shown.contentHeight = await drawAsk(contents, show, drawn);
    if (card !== shown) return;
    resized();
    if (card !== shown) return;
    view.setVisible(true);
    steady(shown);
  };

  return {
    show: async (show, view) => {
      turn += 1;
      const mine = turn;
      if (card !== undefined) drop(card);
      const host = options.host();
      const usable = host !== undefined && !host.isDestroyed();
      look = usable ? await options.look(host).catch(() => NO_LOOK) : NO_LOOK;
      if (mine !== turn) return;
      if (!usable || host.isDestroyed() || askCardBounds(roomIn(host), undefined, 0) === undefined)
        return showApart(show, view);
      apart.hide();
      await showCard(host, show, view);
    },
    withdraw: (show, why) => {
      if (card?.show === show) withdrawAsk(card.view.webContents, show, why);
      else apart.withdraw(show, why);
    },
    again: (show) => {
      if (card?.show === show) steady(card);
      else {
        steadyAt = elapsed();
        apart.again(show);
      }
    },
    hide: () => {
      turn += 1;
      if (card !== undefined) drop(card);
      apart.hide();
    },
  };
};
