import { app, BrowserWindow, screen } from "electron";
import {
  askWebPreferences,
  drawAsk,
  guardAskContents,
  rearmAsk,
  withdrawAsk,
} from "./ask-contents.ts";
import { type AskColors, askPage, type AskPageAnswer } from "./ask-page.ts";
import type { AskSurface } from "./ask-queue.ts";
import type { AskView } from "./ask-view.ts";

export { isDecisionWindow } from "../../electron/decision-windows.ts";

export interface AskWindowOptions {
  readonly colors: () => AskColors;
  readonly answered: (show: string, answer: AskPageAnswer) => void;
  /** The window that drew this show went: closed, crashed, hung, reloaded, or failed to load. */
  readonly gone: (show: string) => void;
  /** A session partition of the ask's own, never the app's: no cookies, storage or cache shared. */
  readonly partition?: string;
}

const WIDTH = 520;
const HEIGHT = 560;
const LEAST_HEIGHT = 140;
const MARGIN = 24;

const awayFromPointer = (width = WIDTH, height = HEIGHT): { x: number; y: number } => {
  const pointer = screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(pointer).workArea;
  const right = pointer.x < area.x + area.width / 2;
  const bottom = pointer.y < area.y + area.height / 2;
  return {
    x: Math.round(right ? area.x + Math.max(0, area.width - width - MARGIN) : area.x + MARGIN),
    y: Math.round(bottom ? area.y + Math.max(0, area.height - height - MARGIN) : area.y + MARGIN),
  };
};

const fit = (win: BrowserWindow, wanted: number) => {
  const [width = WIDTH, height] = win.getContentSize();
  const fitting = Math.min(HEIGHT, Math.max(LEAST_HEIGHT, wanted));
  if (height !== fitting) win.setContentSize(width, fitting);
};

export interface AskWindow extends AskSurface {
  /** Whether it would open: not from the moment a quit begins. */
  readonly opens: () => boolean;
  /** A quit was called off: it opens again. */
  readonly stayed: () => void;
}

/** The ask, drawn in a window of its own that never takes the person's focus. */
export const makeAskWindow = (options: AskWindowOptions): AskWindow => {
  let win: BrowserWindow | undefined;
  let loaded: Promise<void> | undefined;
  const drawn = new WeakMap<BrowserWindow, string>();
  let quitting = false;
  const quits = () => {
    quitting = true;
  };
  app.once("before-quit", quits);

  const open = (): { win: BrowserWindow; loaded: Promise<void> } => {
    if (quitting) throw new Error("The app is quitting.");
    if (win !== undefined && !win.isDestroyed() && loaded !== undefined) return { win, loaded };
    const colors = options.colors();
    const next = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      ...awayFromPointer(),
      show: false,
      resizable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      acceptFirstMouse: true,
      alwaysOnTop: true,
      skipTaskbar: false,
      title: "Gram is asking",
      backgroundColor: colors.background,
      webPreferences: askWebPreferences(options.partition ?? "gram-ask"),
    });
    const contents = next.webContents;
    next.on("closed", () => {
      if (win === next) {
        win = undefined;
        loaded = undefined;
      }
      const show = drawn.get(next);
      if (show !== undefined) options.gone(show);
    });
    const ready = guardAskContents(contents, {
      answered: options.answered,
      resized: (show, height) => {
        if (drawn.get(next) === show) fit(next, height);
      },
      end: () => {
        if (!next.isDestroyed()) next.destroy();
      },
    });
    void next.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(askPage(colors, "window"))}`,
    );
    win = next;
    loaded = ready;
    return { win: next, loaded: ready };
  };

  return {
    show: async (show, view: AskView) => {
      const opened = open();
      drawn.set(opened.win, show);
      await opened.loaded;
      fit(opened.win, await drawAsk(opened.win.webContents, show, view));
      if (!opened.win.isVisible()) {
        const [width, height] = opened.win.getSize();
        const { x, y } = awayFromPointer(width, height);
        opened.win.setPosition(x, y);
        opened.win.showInactive();
      }
    },
    withdraw: (show, why) => {
      if (win === undefined || win.isDestroyed()) return;
      withdrawAsk(win.webContents, show, why);
    },
    again: (show) => {
      if (win !== undefined && !win.isDestroyed() && drawn.get(win) === show)
        rearmAsk(win.webContents);
    },
    hide: () => {
      if (win !== undefined && !win.isDestroyed()) win.hide();
    },
    opens: () => !quitting,
    stayed: () => {
      if (!quitting) return;
      quitting = false;
      app.once("before-quit", quits);
    },
  };
};
