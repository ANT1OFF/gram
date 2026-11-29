import { samePr, type PrStatus, type Thread, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";

import { bindingOf, bindingsOf, isBadgeOf, type PrRef } from "./extra-prs.ts";
import type { CheckPr } from "./local-check-cancel.ts";
import type { LocalCheck, LocalChecksShape } from "./local-checks.ts";

const readAfter = (badge: PrStatus, check: LocalCheck) =>
  badge.updatedAt !== undefined && Date.parse(badge.updatedAt) > check.startedAt;

/** The PRs `thread` binds with a merge armed, main first. */
export const armedOf = (thread: Thread) =>
  bindingsOf(thread).filter((each) => each.mergeWhenReady !== undefined);

export const makeCheckSettle = (localChecks: LocalChecksShape | undefined) => {
  const armed = new Map<ThreadId, ReadonlyArray<CheckPr>>();
  return (
    thread: Thread,
    badge: PrStatus | undefined,
    pr: PrRef | undefined = thread.boundPr,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (localChecks === undefined) return;
      const now = armedOf(thread);
      const was = armed.get(thread.id) ?? [];
      if (now.length > 0) armed.set(thread.id, now);
      else armed.delete(thread.id);
      for (const dropped of was)
        if (!now.some((each) => samePr(each, dropped)))
          yield* localChecks.cancel(dropped, "merge_when_ready was dropped");
      const bound = pr === undefined ? undefined : bindingOf(thread, pr);
      if (bound === undefined || badge === undefined || !isBadgeOf(badge, bound)) return;
      const head = badge.headRefOid;
      if (badge.state === "MERGED") yield* localChecks.cancel(bound, "the pull request merged");
      else if (badge.state === "CLOSED")
        yield* localChecks.cancel(
          bound,
          "the pull request was closed",
          (check) => !readAfter(badge, check),
        );
      else if (head !== undefined)
        yield* localChecks.cancel(
          bound,
          `the pull request's head moved to ${head.slice(0, 7)}`,
          (check) => check.head === head || !readAfter(badge, check),
        );
    });
};
