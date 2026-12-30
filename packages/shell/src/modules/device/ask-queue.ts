import { randomBytes } from "node:crypto";
import { ASK_ARM_MS, askChoiceOf, type AskPageAnswer, saysYes } from "./ask-page.ts";
import type { AskView } from "./ask-view.ts";
import type { AskAnswer, AskRequest } from "./gate.ts";

/**
 * The asks, one on screen at a time. Others wait behind it in the order they came. An ask taken
 * back while on screen stays there as withdrawn until the person dismisses it, so the next ask
 * never slides into its place. An allow counts only for the ask on screen, and only once its
 * content has been there a full second, whatever the page says. A window that goes (closed,
 * crashed, reloaded) takes its ask with it as refused, so the asks behind it are never stuck.
 */

/** Where an ask is drawn: the window the main process owns. */
export interface AskSurface {
  /** Draws an ask and settles once it is on screen. */
  readonly show: (show: string, view: AskView) => Promise<void>;
  readonly withdraw: (show: string, why: string) => void;
  /** The ask on screen still asks, after a choice came to nothing: its second starts again. */
  readonly again: (show: string) => void;
  /** Nothing left to ask: the window goes. */
  readonly hide: () => void;
}

/** A longer yes the app offers beside the plain one. */
export interface AskChoice {
  readonly label: string;
  /** What it allows from now on, for the record of this request. */
  readonly as?: "hour" | "always";
  /** Has the person confirm it, and answers whether it holds: then this ask is allowed too. */
  readonly take: () => Promise<boolean>;
}

export interface AskQueueOptions {
  readonly surface: AskSurface;
  readonly view: (request: AskRequest) => AskView;
  /** Tells the person an ask is waiting, without taking their focus. */
  readonly notify: (view: AskView) => void;
  /** A clock that only goes forward. */
  readonly elapsed: () => number;
}

export interface AskQueue {
  /** The gate's `ask`, with the longer yeses to offer beside it. */
  readonly ask: (
    request: AskRequest,
    withdrawn: AbortSignal,
    choices?: ReadonlyArray<AskChoice>,
  ) => Promise<AskAnswer>;
  /** Asks the person something of the app's own, in its turn: whether they said yes. */
  readonly offer: (view: AskView, withdrawn: AbortSignal) => Promise<boolean>;
  /** What the window answered, for the ask it showed. */
  readonly answered: (show: string, answer: AskPageAnswer) => void;
  /** The window that drew this show went: its ask is refused, or, when withdrawn, let go. */
  readonly gone: (show: string) => void;
  /** The surface was taken away with whatever it drew: that ask is refused, and the next drawn. */
  readonly surfaceGone: () => void;
  /** Ends everything waiting and on screen, as a quit does. */
  readonly close: () => void;
  readonly waiting: () => number;
}

interface Waiting {
  readonly view: () => AskView;
  readonly yes: AskAnswer;
  readonly done: (answer: AskAnswer) => void;
  readonly withdrawn: AbortSignal;
  readonly choices: ReadonlyArray<AskChoice>;
}

type OnScreen =
  | {
      readonly state: "asking";
      readonly show: string;
      readonly item: Waiting;
      readonly shownAt: number;
      readonly choosing?: boolean;
    }
  | { readonly state: "withdrawn"; readonly show: string };

const NO: AskAnswer = { allowed: false };

export const makeAskQueue = (options: AskQueueOptions): AskQueue => {
  const waiting: Array<Waiting> = [];
  let onScreen: OnScreen | undefined;
  let closed = false;

  const next = () => {
    if (onScreen !== undefined || closed) return;
    const item = waiting.shift();
    if (item === undefined) {
      options.surface.hide();
      return;
    }
    if (item.withdrawn.aborted) {
      item.done(NO);
      next();
      return;
    }
    const show = randomBytes(12).toString("base64url");
    let view: AskView;
    try {
      view = item.view();
    } catch {
      item.done(NO);
      next();
      return;
    }
    onScreen = { state: "asking", show, item, shownAt: options.elapsed() };
    try {
      options.notify(view);
    } catch (_tellingThePersonIsACourtesyTheAskIs) {}
    options.surface
      .show(show, view)
      .then(() => {
        if (onScreen?.show === show && onScreen.state === "withdrawn")
          options.surface.withdraw(show, "Withdrawn");
      })
      .catch(() => {
        if (onScreen?.show !== show) return;
        if (onScreen.state === "asking") item.done(NO);
        onScreen = undefined;
        next();
      });
  };

  const wait = (
    view: () => AskView,
    yes: AskAnswer,
    withdrawn: AbortSignal,
    choices: ReadonlyArray<AskChoice> = [],
  ) =>
    new Promise<AskAnswer>((done) => {
      if (closed || withdrawn.aborted) {
        done(NO);
        return;
      }
      const item: Waiting = { view, yes, done, withdrawn, choices };
      withdrawn.addEventListener(
        "abort",
        () => {
          const at = waiting.indexOf(item);
          if (at >= 0) {
            waiting.splice(at, 1);
            done(NO);
            return;
          }
          if (onScreen?.state === "asking" && onScreen.item === item) {
            const { show } = onScreen;
            onScreen = { state: "withdrawn", show };
            done(NO);
            try {
              options.surface.withdraw(show, "Withdrawn");
            } catch (_theWindowIsGoingItSaysSoItself) {}
          }
        },
        { once: true },
      );
      waiting.push(item);
      next();
    });

  const settle = (item: Waiting, answer: AskAnswer) => {
    onScreen = undefined;
    item.done(answer);
    next();
  };

  const take = async (show: string, item: Waiting, choice: AskChoice) => {
    const taken = await choice.take().catch(() => false);
    if (onScreen?.state !== "asking" || onScreen.show !== show) return;
    if (taken)
      return settle(
        item,
        item.yes.allowed && choice.as !== undefined ? { ...item.yes, as: choice.as } : item.yes,
      );
    onScreen = { state: "asking", show, item, shownAt: options.elapsed() };
    options.surface.again(show);
  };

  const gone = (show: string) => {
    const current = onScreen;
    if (current === undefined || current.show !== show) return;
    onScreen = undefined;
    if (current.state === "asking") current.item.done(NO);
    next();
  };

  return {
    ask: (request, withdrawn, choices = []) => {
      const view = () => ({
        ...options.view(request),
        ...(choices.length === 0 ? {} : { choices: choices.map(({ label }) => label) }),
      });
      return wait(view, { allowed: true, hash: request.hash }, withdrawn, choices);
    },
    offer: async (view, withdrawn) =>
      (await wait(() => view, { allowed: true, hash: "" }, withdrawn)).allowed,
    answered: (show, answer) => {
      const current = onScreen;
      if (current === undefined || current.show !== show) return;
      if (current.state === "withdrawn") {
        if (saysYes(answer)) return;
        onScreen = undefined;
        next();
        return;
      }
      if (answer === "dismiss") return;
      if (saysYes(answer) && options.elapsed() - current.shownAt < ASK_ARM_MS) return;
      const at = askChoiceOf(answer);
      if (at === undefined) return settle(current.item, answer === "allow" ? current.item.yes : NO);
      const choice = current.item.choices[at];
      if (choice === undefined || current.choosing === true) return;
      onScreen = { ...current, choosing: true };
      void take(show, current.item, choice);
    },
    gone,
    surfaceGone: () => {
      if (onScreen !== undefined) gone(onScreen.show);
    },
    close: () => {
      closed = true;
      for (const item of waiting.splice(0)) item.done(NO);
      if (onScreen?.state === "asking") onScreen.item.done(NO);
      onScreen = undefined;
      options.surface.hide();
    },
    waiting: () => waiting.length + (onScreen?.state === "asking" ? 1 : 0),
  };
};
