import {
  armedFollowerOf,
  claimsPr,
  MAX_EXTRA_PRS,
  samePr,
  type BoundPr,
  type Thread,
} from "@gram/contracts";

/** The thread besides `threadId`, not archived, with `pr`'s merge armed, main or followed. */
export const armedByOtherOf = (
  threads: ReadonlyArray<Thread>,
  threadId: string,
  pr: Pick<BoundPr, "repo" | "number">,
): Thread | undefined =>
  threads.find(
    (other) =>
      other.id !== threadId &&
      !other.parked &&
      [...(other.boundPr === undefined ? [] : [other.boundPr]), ...(other.extraPrs ?? [])].some(
        (bound) => bound.mergeWhenReady !== undefined && samePr(bound, pr),
      ),
  );

/** Whether `armedByOtherOf` finds one. */
export const armedByOther = (
  threads: ReadonlyArray<Thread>,
  threadId: string,
  pr: Pick<BoundPr, "repo" | "number">,
): boolean => armedByOtherOf(threads, threadId, pr) !== undefined;

/** The refusal for arming `pr` while `armedByOtherOf` finds another thread has it armed. */
export const armedByOtherRefusal = (
  threads: ReadonlyArray<Thread>,
  threadId: string,
  pr: Pick<BoundPr, "repo" | "number">,
): string | undefined => {
  const armed = armedByOtherOf(threads, threadId, pr);
  return armed === undefined
    ? undefined
    : `${pr.repo}#${pr.number} is already set to merge from “${armed.title}” [thread ${armed.id}], so this thread can't set it to merge too.`;
};

const passive = (bound: BoundPr): BoundPr => {
  const { mergeWhenReady: _, mergeWaiting: __, ...rest } = bound;
  return rest;
};

/**
 * `next`, a thread coming back into use (restored from the archive, reopened, or brought in), with
 * no claim on a PR another thread, not archived, already claims: its main PR another thread follows
 * with a merge armed becomes one it follows beside it with no merge of its own, and a followed PR
 * of its with a merge another thread claims keeps the PR but drops that merge. With no room to
 * follow one more PR, it stays archived. `next` itself when nothing changes.
 */
export const reactivatedClaims = (threads: ReadonlyArray<Thread>, next: Thread): Thread => {
  const contested = (pr: BoundPr) =>
    threads.some((other) => other.id !== next.id && !other.parked && claimsPr(other, pr));
  const extras = (next.extraPrs ?? []).map((extra) =>
    extra.mergeWhenReady !== undefined && contested(extra) ? passive(extra) : extra,
  );
  const changed = extras.some((extra, i) => extra !== next.extraPrs?.[i]);
  const main = next.boundPr;
  if (main === undefined || armedFollowerOf(threads, next.id, main) === undefined)
    return changed ? { ...next, extraPrs: extras } : next;
  if (extras.length >= MAX_EXTRA_PRS) return { ...next, parked: true };
  const { boundPr: _, ...rest } = next;
  return { ...rest, extraPrs: [...extras, passive(main)] };
};
