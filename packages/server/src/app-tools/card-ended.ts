import type { AppToolError, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import type { AppToolDefinition } from "./definition.ts";

const endedUnanswered = (exit: Exit.Exit<void, AppToolError>): boolean => {
  if (Exit.hasInterrupts(exit)) return true;
  const resolution = Option.getOrUndefined(Exit.findErrorOption(exit))?.approvalResolution;
  return resolution?.origin === "runtime" && !resolution.reason.endsWith("-cleanup-failed");
};

/** An ask for a call's approval that tells the tool how it ended (`AppToolDefinition.cardEnded`). */
export const tellingCardEnded =
  (definition: AppToolDefinition, threadId: ThreadId, target: unknown) =>
  (asking: Effect.Effect<void, AppToolError>): Effect.Effect<void, AppToolError> =>
    asking.pipe(
      Effect.onExit(
        (exit) =>
          definition.cardEnded?.(
            threadId,
            target,
            endedUnanswered(exit) ? "unanswered" : "answered",
          ) ?? Effect.void,
      ),
    );
