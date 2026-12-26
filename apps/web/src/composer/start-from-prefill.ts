import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";

import type { StartFromPick } from "./start-from";

/** What the next New form starts from: a pick carried from the other form, or an issue to read. */
export type StartFromSeed =
  | { readonly kind: "pick"; readonly pick: StartFromPick }
  | { readonly kind: "issue"; readonly repo: string; readonly number: number };

let pending: StartFromSeed | undefined;

/** Hands `seed` to the next New form that opens (the palette's Start, or Team ⇄ Chat). */
export function prefillStartFrom(seed: StartFromSeed | undefined) {
  pending = seed;
}

/** Whether a pick or an issue waits for the next New form. */
export const startFromHanded = (): boolean => pending !== undefined;

const takePending = () => {
  const taken = pending;
  pending = undefined;
  return taken;
};

/**
 * The New form's Start from, seeded once from `prefillStartFrom`: a carried pick as it was, or an
 * issue read once the form has its repository, until the person picks or clears. `note` says
 * while the seeded issue is read, or why it couldn't be.
 */
export function useStartFrom(repoPath: string) {
  const api = useApi();
  const [seed] = useState(takePending);
  const [chosen, setChosen] = useState<{ readonly pick: StartFromPick | undefined }>();
  const seededIssue = seed?.kind === "issue" ? seed : undefined;
  const read = useQuery({
    queryKey: ["startFrom.issue", repoPath, seededIssue?.repo, seededIssue?.number],
    queryFn: () => api.startFromIssue(repoPath, seededIssue!.repo, seededIssue!.number),
    enabled: seededIssue !== undefined && repoPath !== "" && chosen === undefined,
    retry: false,
    staleTime: Infinity,
  });
  const seeded: StartFromPick | undefined =
    seed?.kind === "pick"
      ? seed.pick
      : read.data === undefined
        ? undefined
        : { kind: "issue", issue: read.data };
  const pick = chosen === undefined ? seeded : chosen.pick;
  const note =
    seededIssue === undefined || chosen !== undefined
      ? undefined
      : read.isError
        ? errorMessage(read.error) || `Couldn't read #${seededIssue.number}.`
        : read.data === undefined && repoPath !== ""
          ? `Reading #${seededIssue.number}…`
          : undefined;
  const setPick = (next: StartFromPick | undefined) => setChosen({ pick: next });
  return { pick, setPick, note } as const;
}
