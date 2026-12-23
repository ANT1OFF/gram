import type { WebContents } from "electron";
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
  /** They crashed, hung, reloaded or failed to load: what they drew can't be trusted to be there. */
  readonly end: () => void;
}

/** Holds `contents` to the ask's page, and settles once that has loaded. */
export const guardAskContents = (
  contents: WebContents,
  { answered, resized, end }: AskContentsEvents,
): Promise<void> => {
  markDecisionWindow(contents);
  contents.setVisualZoomLevelLimits(1, 1).catch(() => undefined);
  contents.on("before-input-event", (event, input) => {
    if (input.control || input.meta) event.preventDefault();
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

/** Has the page count its second again: the ask moved, or its window came back. */
export const rearmAsk = (contents: WebContents): void => {
  void contents.executeJavaScript("window.rearmAsk()").catch(() => undefined);
};
