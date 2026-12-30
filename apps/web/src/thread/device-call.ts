import * as Predicate from "effect/Predicate";

import { toolNameOf, type AnyToolPart, type ToolPhase } from "./parts";

const TOOL = /^(?:mcp__gram__)?device_(run|read_file|list_files|app)$/;

/** Whether a call asks the person's own computer. */
export const isDeviceCall = (part: AnyToolPart): boolean => TOOL.test(toolNameOf(part));

/** What an app tool answered: its result as an object, whichever way the agent's transport kept it. */
export const toolAnswer = (output: unknown): unknown => {
  const only: unknown = Array.isArray(output) && output.length === 1 ? output[0] : undefined;
  const inner =
    Predicate.hasProperty(only, "type") &&
    only.type === "text" &&
    Predicate.hasProperty(only, "text")
      ? only.text
      : undefined;
  const text = typeof output === "string" ? output : inner;
  if (typeof text !== "string") return output;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return output;
  }
};

/** How a call to the person's computer went, for its one line in the chat. */
export interface DeviceOutcome {
  readonly label: string;
  readonly ended?: string;
  /** The mark of one that didn't run. */
  readonly phase?: "cancelled" | "denied";
  /** The person was asked, so the line stays in sight on its own. */
  readonly asked: boolean;
}

const REFUSED: Readonly<Record<string, string>> = {
  "not-allowed-by-person": "You said no",
  "not-answered": "Not answered in time",
  "timed-out": "Not answered in time",
};

const LOST = new Set(["away", "turn-changed"]);

const textIn = (answer: unknown, key: string): unknown =>
  Predicate.isObject(answer) ? (answer as Record<string, unknown>)[key] : undefined;

const endedAs = (answer: unknown): string | undefined => {
  const code = textIn(answer, "exitCode");
  if (textIn(answer, "timedOut") === true) return "stopped at its time limit";
  if (code === 0) return "finished";
  return typeof code === "number" ? `ended with ${code}` : undefined;
};

/** `undefined` for a call that is still going, or whose answer doesn't say. */
export const deviceOutcome = (part: AnyToolPart): DeviceOutcome | undefined => {
  if (!isDeviceCall(part) || part.state !== "output-available") return undefined;
  const answer = toolAnswer(part.output);
  const machine = textIn(answer, "machine") === "Mac" ? "Mac" : "computer";
  const refused = textIn(answer, "refused");
  if (typeof refused === "string") {
    const asked = textIn(answer, "asked") === true;
    const label =
      REFUSED[refused] ??
      (refused === "cut-off" ? `The connection to your ${machine} ended` : undefined) ??
      (asked && LOST.has(refused)
        ? refused === "away"
          ? `Your ${machine} went offline before you answered`
          : "Taken back before you answered"
        : undefined);
    return label === undefined
      ? undefined
      : { label, asked: true, phase: refused === "not-allowed-by-person" ? "denied" : "cancelled" };
  }
  const ended = endedAs(answer);
  const how = {
    once: `Allowed once on your ${machine}`,
    hour: `Allowed for 1 hour on your ${machine}`,
    always: `Always allowed on your ${machine}`,
    beforehand: `Done without asking on your ${machine}`,
  }[String(textIn(answer, "allowed"))];
  return how === undefined
    ? undefined
    : {
        label: how,
        asked: textIn(answer, "allowed") !== "beforehand",
        ...(ended === undefined ? {} : { ended }),
      };
};

/** The row's words before there is an outcome. */
export const deviceDoing = (phase: ToolPhase): string =>
  phase === "awaiting" ? "Your computer is asking" : "Using your computer";
