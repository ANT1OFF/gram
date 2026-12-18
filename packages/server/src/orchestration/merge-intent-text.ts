import { inlineText, type WorkerPr } from "@gram/contracts";

const HOLD_MAX = 200;

/**
 * What Gram will do about merging a PR, as a digest row gives it (`serializeDigest`'s words):
 * armed, held and why, or flagged as green and mergeable with nothing set to merge or hold it.
 * Nothing for a PR that is not open, or has no intent and no flag.
 */
export const mergeIntentText = (
  pr: Pick<WorkerPr, "state" | "mergeWhenReady" | "unarmedReadyMin">,
): ReadonlyArray<string> => {
  if (pr.state !== undefined && pr.state !== "open") return [];
  const intent = pr.mergeWhenReady;
  if (intent === undefined)
    return pr.unarmedReadyMin === undefined
      ? []
      : [`green and mergeable ${pr.unarmedReadyMin} min, neither armed nor held`];
  if (intent.hold === undefined) {
    const after = (intent.after ?? []).map((ref) => `${ref.repo}#${ref.number}`);
    return [
      `merge armed${after.length === 0 ? "" : ` after ${after.join(", ")}`}${intent.refused === true ? ", refused on this head" : ""}`,
    ];
  }
  const facts = [
    intent.heldBy === "orchestrator" ? "by you" : "by the worker",
    ...(intent.heldMin === undefined ? [] : [`${intent.heldMin} min`]),
    ...(intent.holdWaitsOn === "agent" ? ["waits on an agent"] : []),
    ...(intent.holdIdle === true ? ["nothing set to end it"] : []),
  ];
  return [`merge held (${facts.join(", ")}): "${inlineText(intent.hold, HOLD_MAX)}"`];
};
