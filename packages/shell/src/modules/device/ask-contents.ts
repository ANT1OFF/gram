import type { BrowserWindow, WebContents, WebContentsView } from "electron";
import { markDecisionWindow } from "../../electron/decision-windows.ts";
import { askAnswerOf, type AskPageAnswer, askSizeOf } from "./ask-page.ts";
import type { AskView } from "./ask-view.ts";

/** What an ask's web contents may do: draw the one page, in a session of its own, and no more. */
export const askWebPreferences = (partition: string): Electron.WebPreferences => ({
  partition,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
  spellcheck: false,
  devTools: false,
  javascript: true,
  images: false,
  webgl: false,
  navigateOnDragDrop: false,
  focusOnNavigation: false,
  zoomFactor: 1,
});

export interface AskContentsEvents {
  readonly answered: (show: string, answer: AskPageAnswer) => void;
  readonly resized?: (show: string, height: number) => void;
  /** The person pressed Escape in it, to go back to where they were. */
  readonly left?: () => void;
  /** They crashed, hung, reloaded or failed to load: what they drew can't be trusted to be there. */
  readonly end: () => void;
}

/** Holds `contents` to the ask's page, and settles once that has loaded. */
export const guardAskContents = (
  contents: WebContents,
  { answered, resized, left, end }: AskContentsEvents,
): Promise<void> => {
  markDecisionWindow(contents);
  contents.setVisualZoomLevelLimits(1, 1).catch(() => undefined);
  contents.on("before-input-event", (event, input) => {
    if (input.control || input.meta) event.preventDefault();
    if (left !== undefined && input.type === "keyDown" && input.key === "Escape") {
      event.preventDefault();
      left();
    }
  });
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("page-title-updated", (event, title) => {
    event.preventDefault();
    const answer = askAnswerOf(title);
    if (answer !== undefined) answered(answer.show, answer.answer);
    const size = askSizeOf(title);
    if (size !== undefined) resized?.(size.show, size.height);
  });
  let finished = false;
  contents.on("render-process-gone", end);
  contents.on("unresponsive", end);
  contents.on("did-start-loading", () => {
    if (finished) end();
  });
  return new Promise<void>((done, failed) => {
    contents.once("did-finish-load", () => {
      finished = true;
      done();
    });
    contents.once("did-fail-load", () => {
      failed(new Error("The ask didn't load."));
      end();
    });
    contents.once("destroyed", () => failed(new Error("The ask went.")));
  });
};

/**
 * Calls `pointed` for each thing the pointer does to the page of `host`, with a test of whether that
 * was within the box of a view drawn over the page. A view takes the pointer there itself, so it is
 * the page's only while the system draws something of the page's over the view, such as an open list
 * of choices, or as that goes away. Answers what stops it.
 */
export const whenPointedAt = (
  host: BrowserWindow,
  pointed: (at: (view: WebContentsView) => boolean) => void,
): (() => void) => {
  const { webContents } = host;
  const heard = (_event: unknown, { globalX, globalY, type }: Electron.MouseInputEvent) => {
    if (type === "mouseLeave" || globalX === undefined || globalY === undefined) return;
    const { x, y } = host.getContentBounds();
    const [left, top] = [globalX - x, globalY - y];
    pointed((view) => {
      const box = view.getBounds();
      return left >= box.x && left < box.x + box.width && top >= box.y && top < box.y + box.height;
    });
  };
  webContents.on("before-mouse-event", heard);
  return () => {
    if (!webContents.isDestroyed()) webContents.off("before-mouse-event", heard);
  };
};

/** Draws an ask in its loaded page, and answers how tall it wants to be. */
export const drawAsk = async (
  contents: WebContents,
  show: string,
  view: AskView,
): Promise<number> => {
  const height: unknown = await contents.executeJavaScript(
    `window.showAsk(${JSON.stringify(show)}, ${JSON.stringify(view)})`,
  );
  return typeof height === "number" ? height : 0;
};

export const withdrawAsk = (contents: WebContents, show: string, why: string): void => {
  void contents
    .executeJavaScript(`window.withdrawAsk(${JSON.stringify(show)}, ${JSON.stringify(why)})`)
    .catch(() => undefined);
};

/** Puts the focus at the ask's start, for someone who goes to it by keyboard. */
export const focusAsk = (contents: WebContents): void => {
  void contents.executeJavaScript("window.focusAsk()").catch(() => undefined);
};

/** Has the page count its second again: the ask moved, or its window came back. */
export const rearmAsk = (contents: WebContents): void => {
  void contents.executeJavaScript("window.rearmAsk()").catch(() => undefined);
};
