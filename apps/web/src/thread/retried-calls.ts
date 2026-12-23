import type { GramUIMessage } from "@gram/contracts";
import { createContext, use } from "react";

import { isToolPart, toolNameOf, toolPhase, type AnyToolPart } from "./parts";

const NONE: ReadonlySet<string> = new Set();

const PER_TRY = new Set([
  "idempotencykey",
  "expectedrevision",
  "expectedversion",
  "ifmatch",
  "etag",
]);
const LIMITS = new Set(["timeout", "timeoutms"]);

const plain = (key: string) => key.replaceAll(/[_-]/g, "").toLowerCase();

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const without = (value: Readonly<Record<string, unknown>>, ...left: ReadonlySet<string>[]) =>
  Object.entries(value).filter(([key]) => !left.some((keys) => keys.has(plain(key))));

const requestOf = (input: unknown): unknown =>
  isRecord(input)
    ? Object.fromEntries(
        without(input, PER_TRY, LIMITS).map(([key, value]) => [
          key,
          Array.isArray(value)
            ? value.map((each: unknown) =>
                isRecord(each) ? Object.fromEntries(without(each, PER_TRY)) : each,
              )
            : value,
        ]),
      )
    : input;

const inOrder = (_key: string, value: unknown) =>
  isRecord(value)
    ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)))
    : value;

const askOf = (part: AnyToolPart) =>
  `${toolNameOf(part)}\n${JSON.stringify(requestOf(part.input), inOrder)}`;

const cameToNothing = (output: unknown) => {
  if (!isRecord(output)) return false;
  const code = output["exitCode"] ?? output["exit_code"];
  return (
    output["interrupted"] === true ||
    output["isError"] === true ||
    (typeof code === "number" && code !== 0)
  );
};

const worked = (part: AnyToolPart) =>
  part.state === "output-available" && part.preliminary !== true && !cameToNothing(part.output);

const failed = (part: AnyToolPart) =>
  part.state === "output-error" &&
  part.input !== undefined &&
  toolPhase(part.state, part.errorText) === "error";

/**
 * The failed calls of a reply that the agent made again later with the same request and that then
 * worked. What may change from one try to the next (an idempotency key, the revision it expects, a
 * timeout) doesn't make it another request; the same words inside what is saved do. A call that
 * never worked is not among them.
 */
export function retriedCalls(parts: GramUIMessage["parts"]): ReadonlySet<string> {
  const calls = parts.filter(isToolPart);
  const names = new Set(calls.filter(failed).map(toolNameOf));
  if (names.size === 0) return NONE;
  const madeGood = new Set<string>();
  const retried = new Set<string>();
  for (const part of calls.toReversed()) {
    if (!names.has(toolNameOf(part))) continue;
    if (worked(part)) madeGood.add(askOf(part));
    else if (failed(part) && madeGood.has(askOf(part))) retried.add(part.toolCallId);
  }
  return retried;
}

/** The retried calls of the reply being drawn (`retriedCalls`), for its cards. */
export const RetriedCallsContext = createContext<ReadonlySet<string>>(NONE);

export const useRetriedCalls = () => use(RetriedCallsContext);
