import {
  requiredChecksGreen,
  withLooksGood,
  type PrStatus,
  type ThreadSummary,
} from "@gram/contracts";
import { useCallback, useMemo } from "react";
import { create } from "zustand";

import { identityOf, targetBadge } from "@/panels/pr-identity";
import { useSaveSettings } from "@/settings/use-save-settings";
import { useServerSettings } from "@/settings-sync/store";

/** A worker's pull request at the commit a person would look at. */
export interface ReviewablePr {
  readonly pr: PrStatus;
  readonly head: string;
  /** Its entry in `work.looksGood`: the PR and that commit. */
  readonly key: string;
}

/** Where finished work stands with the person: not looked at yet, or approved and ready to ship. */
export type ReviewStage = "review" | "ship";

const changesAsked = (pr: PrStatus): boolean =>
  pr.reviewDecision === "CHANGES_REQUESTED" || pr.review?.verdictOnHead === "changesRequested";

type ReviewSource = Pick<ThreadSummary, "git"> & {
  readonly thread: Pick<ThreadSummary["thread"], "boundPr">;
};

/** The thread's own open pull request and the commit it stands at, whatever its checks say. */
export const openPrOf = (summary: ReviewSource | undefined): ReviewablePr | undefined => {
  const pr = targetBadge(summary?.git, summary?.thread.boundPr);
  if (pr === undefined || pr.state !== "OPEN" || pr.isDraft || !pr.headMatches) return undefined;
  const { headRefOid: head } = pr;
  if (head === undefined) return undefined;
  const { repo, number } = identityOf(pr, summary?.git?.origin);
  if (repo === undefined) return undefined;
  return { pr, head, key: `${repo.toLowerCase()}#${number} ${head}` };
};

/**
 * The pull request a person can look at now: open, its checks done and green, nothing asked of the
 * worker, and not one the orchestrator already set to merge by itself.
 */
export const reviewablePr = (summary: ReviewSource | undefined): ReviewablePr | undefined => {
  const open = openPrOf(summary);
  if (open === undefined || summary?.thread.boundPr?.mergeWhenReady !== undefined) return undefined;
  const { pr } = open;
  const clear = requiredChecksGreen(pr) && pr.mergeState !== "DIRTY" && !changesAsked(pr);
  return clear ? open : undefined;
};

/** Where a worker's pull request stands with the person; `undefined` while there is none to look at. */
export const reviewStage = (
  summary: ReviewSource | undefined,
  approved: ReadonlySet<string>,
): ReviewStage | undefined => {
  const found = reviewablePr(summary);
  return found === undefined ? undefined : approved.has(found.key) ? "ship" : "review";
};

const useUnsaved = create<Readonly<Record<string, { readonly good: boolean }>>>()(() => ({}));

/** What people said looks good, by pull request and commit, on every device. */
export function useLooksGood(): ReadonlySet<string> {
  const entries = useServerSettings((s) => s.settings?.work?.looksGood);
  const pending = useUnsaved();
  return useMemo(
    () =>
      new Set(
        Object.entries(pending).reduce<readonly string[]>(
          (all, [key, { good }]) => withLooksGood(all, key, good),
          entries ?? [],
        ),
      ),
    [entries, pending],
  );
}

/** Says a pull request looks good at one commit, or takes that back; undone if the save fails. */
export function useSetLooksGood(): (key: string, good: boolean) => Promise<void> {
  const save = useSaveSettings();
  return useCallback(
    async (key, good) => {
      const said = { good };
      useUnsaved.setState({ [key]: said });
      try {
        await save({ work: { looksGood: { key, good } } });
      } finally {
        const { [key]: latest, ...others } = useUnsaved.getState();
        if (latest === said) useUnsaved.setState(others, true);
      }
    },
    [save],
  );
}
