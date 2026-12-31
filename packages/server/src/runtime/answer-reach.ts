import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { ActingPerson } from "../embedding/person.ts";
import { ActingInWindow, WINDOW_REFUSAL } from "../rpc/window-reach.ts";

/**
 * Who may answer a card the server raised, beyond reaching its thread (`answerAdmission`). It is
 * checked where every answer to such a card is taken (`respondToServer`), whatever brought the
 * answer: the socket's `thread.respond` or `thread.respondMany`, `POST /asks/answer`, or code in
 * this process. Every card names one: there is no default.
 *
 * Declining usually just withdraws a change. Choose `localAppOnly` for a card whose decline
 * is remembered and affects later runs.
 *
 * - `anyone`: whoever may answer the thread. For work on the thread itself, which they may do or
 *   approve directly.
 * - `localApp`: the desktop app on this computer alone ({@link AnsweredInLocalApp}). Never a paired
 *   browser, a person signed in through a proxy, or code in this process. For a card whose approval
 *   does what only the local app may do directly, as `connectors.add` is.
 * - `localAppOnly`: both approval and decline require the local app and the current card key.
 * - `lasting`: whoever may answer the thread, apart from a person in a window's sign-in
 *   (`ActingInWindow`), who may not make such a change directly either (`rpc/window-reach.ts`).
 *   For a card whose approval sets up what goes on after the work at hand: a workspace's charter
 *   or settings, a project's, a routine.
 * - `onDevice`: nobody approves it here, since the person's own computer asks them and only what it
 *   hears there counts. That person alone may decline.
 * - `deployment`: never a person signed in through a proxy (`ActingPerson`), who may not change
 *   the server's own setup directly either (`DEPLOYMENT_RPCS`).
 */
export type ApprovalReach =
  | "anyone"
  | "lasting"
  | "localApp"
  | "localAppOnly"
  | "deployment"
  | { readonly onDevice: string };

/**
 * Whether this fiber's answer came over the local app's own connection, as the transport stamped
 * it (`isLocalApp`). Only the socket's answer handlers set it (`rpc/handlers/respond.ts`).
 */
export const AnsweredInLocalApp = Context.Reference<boolean>("@gram/server/AnsweredInLocalApp", {
  defaultValue: () => false,
});

/** `effect` as an answer given in the local app on this computer, for a test that answers in-process. */
export const asLocalAppAnswerForTests = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, AnsweredInLocalApp, true);

export const APPROVE_IN_LOCAL_APP =
  "This can only be approved in Gram on the computer it runs on, not from a paired browser. You can still decline it here.";

export const DEPLOYMENT_APPROVAL =
  "Not yours to approve: this changes the server's own setup, which comes from its deployment, not from the people signed in to it. You can still decline it.";

export const ALLOW_ON_DEVICE =
  "This can only be allowed on the computer it is about, where the exact request is shown. You can still say no here.";

const NOT_YOUR_DEVICE = "Only the person whose computer this is about can answer it.";

const ANSWER_IN_LOCAL_APP = "Answer this card in Gram on the computer it runs on.";

/** What a person signed in through a proxy can't answer of a card of `reach`, and why. */
export const withheldFromSignedIn = (
  reach: ApprovalReach,
): { readonly allowWithheld?: string; readonly answerWithheld?: string } | undefined =>
  reach === "localAppOnly"
    ? { answerWithheld: ANSWER_IN_LOCAL_APP }
    : reach === "localApp" || reach === "deployment"
      ? { allowWithheld: DEPLOYMENT_APPROVAL }
      : undefined;

/** Why this fiber's caller may not answer a card of `reach`; undefined when they may. */
export const reachRefusal = (
  reach: ApprovalReach,
  decision: "allow" | "deny",
): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    if (typeof reach === "object") {
      if ((yield* ActingPerson) !== reach.onDevice) return NOT_YOUR_DEVICE;
      return decision === "deny" ? undefined : ALLOW_ON_DEVICE;
    }
    if (reach === "localAppOnly")
      return (yield* ActingPerson) === undefined && (yield* AnsweredInLocalApp)
        ? undefined
        : ANSWER_IN_LOCAL_APP;
    if (decision === "deny" || reach === "anyone") return undefined;
    if (reach === "lasting") return (yield* ActingInWindow) ? WINDOW_REFUSAL : undefined;
    if ((yield* ActingPerson) !== undefined) return DEPLOYMENT_APPROVAL;
    if (reach === "localApp" && !(yield* AnsweredInLocalApp)) return APPROVE_IN_LOCAL_APP;
    return undefined;
  });
