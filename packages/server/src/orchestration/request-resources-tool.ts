import { AppToolError, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { defineAppTool } from "../app-tools/definition.ts";
import type { WorkerMachineResize } from "../embedding/worker-machines.ts";
import type { HeavyAnswer } from "./heavy-turns-coordinator.ts";

/** The longest one ask may hold a larger size for, in minutes. */
export const MAX_HOLD_MINUTES = 120;

const time = (epochMs: number) => new Date(epochMs).toISOString().slice(11, 16);

/** What the caller is told of a resize that the provider answered. */
export const resizeWords = (
  answered: WorkerMachineResize & { readonly machine: string },
): string => {
  if (answered.kind === "refused") return answered.message;
  const size = answered.size ?? "the size asked for";
  const said = answered.message === undefined ? "" : ` ${answered.message}`;
  switch (answered.state) {
    case "grown":
      return `${answered.machine} now holds ${size}${answered.until === undefined ? "" : ` until ${time(answered.until)} UTC`}. Run the heavy step now, and give it back with size "default" when it is done.`;
    case "waiting":
      return `${answered.machine} asked for ${size}, and its node has no room for it yet: it is applied as soon as there is.${said} Your step may run at the smaller size meanwhile.`;
    case "releasing":
      return `${answered.machine} is going back to ${answered.start ?? "the size it started at"}.${said}`;
    case "released":
      return `${answered.machine} runs at ${answered.start ?? answered.size ?? "the size it started at"} again.`;
    case "infeasible":
      return `${answered.machine}'s node can never hold ${size}, so it kept the size it had.${said} Run the step there, or ask for a smaller size.`;
  }
};

/**
 * What the caller is told of its ask: `resizeWords`, except for a give-back (size `default`) the
 * machine answered with a size it still holds. On a shared machine a give-back drops only the
 * caller's own hold, and the machine keeps the largest that still stands: another worker's, or what
 * its provider keeps for a machine several workers share. That is `kept`: the caller's hold is gone,
 * and there is nothing more for it to give back.
 */
export const resizeAnswer = (
  answered: WorkerMachineResize & { readonly machine: string },
  gaveBack: boolean,
): { readonly state: string; readonly said: string } => {
  if (answered.kind === "refused") return { state: "refused", said: answered.message };
  if (!gaveBack || (answered.state !== "grown" && answered.state !== "waiting"))
    return { state: answered.state, said: resizeWords(answered) };
  const size = answered.size ?? "a larger size";
  const until = answered.until === undefined ? "" : ` until ${time(answered.until)} UTC`;
  return {
    state: "kept",
    said: `Your hold on ${answered.machine} is given back. The machine still holds ${size}${until} because another worker's hold on it, or the size kept for a machine several workers share, still stands. There is nothing more for you to give back.`,
  };
};

interface RequestResourcesAnswer {
  readonly machine: string;
  readonly state: string;
  readonly said: string;
  readonly position?: number;
  readonly askAgainAt?: string;
  readonly size?: string;
  readonly until?: string;
}

/** The `request_resources` tool, over the sandbox planner's `resize` (`worker-sandbox.ts`). */
export const makeRequestResources = (
  resize: (
    caller: ThreadId,
    input: {
      readonly size: string;
      readonly minutes?: number | undefined;
      readonly reason?: string | undefined;
    },
  ) => Effect.Effect<HeavyAnswer, AppToolError>,
) =>
  defineAppTool({
    descriptor: {
      name: "request_resources",
      class: "self",
      description: `For a heavy step in your shell on a hosted machine, ask for \`size\` \`large\` (\`xlarge\` where allowed) for \`minutes\` (at most 120) with a \`reason\`, and give it back with \`default\` after. Asking again extends it. A shared machine holds the largest size a worker there asked for; your orchestrator's gives a turn, no more memory.`,
    },
    audience: ["worker"],
    input: Schema.Struct({
      size: Schema.NonEmptyString.check(Schema.isMaxLength(40)),
      minutes: Schema.optionalKey(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_HOLD_MINUTES })),
      ),
      reason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
    }),
    handle: (caller, input) =>
      resize(caller, input).pipe(
        Effect.flatMap((answered): Effect.Effect<RequestResourcesAnswer, AppToolError> =>
          answered.kind === "queued"
            ? Effect.succeed({
                machine: answered.machine,
                state: "queued",
                position: answered.position,
                said: answered.said,
                askAgainAt: new Date(answered.askAgainAt).toISOString(),
              })
            : answered.kind === "notExtended"
              ? Effect.succeed({
                  machine: answered.machine,
                  state: "notExtended",
                  said: answered.said,
                  until: new Date(answered.until).toISOString(),
                })
              : answered.kind === "turn"
                ? Effect.succeed({
                    machine: answered.machine,
                    state: answered.until === undefined ? "released" : "turn",
                    said: answered.said,
                    ...(answered.until === undefined
                      ? {}
                      : { until: new Date(answered.until).toISOString() }),
                  })
                : answered.kind === "refused"
                  ? Effect.fail(
                      new AppToolError({ tool: "request_resources", message: answered.message }),
                    )
                  : Effect.succeed({
                      machine: answered.machine,
                      ...resizeAnswer(answered, input.size.trim() === "default"),
                      ...(answered.size === undefined ? {} : { size: answered.size }),
                      ...(answered.until === undefined
                        ? {}
                        : { until: new Date(answered.until).toISOString() }),
                    }),
        ),
      ),
  });
