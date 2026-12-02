import {
  HostId,
  type CheckoutRequest,
  type ModelRef,
  type PermissionMode,
  type StartFromItem,
  type Thread,
} from "@gram/contracts";
import { useState } from "react";

import type { Api } from "@/api/types";

import { branchOfRef, issueBranchName, type StartFromPick } from "./start-from";
import { useStartFrom } from "./start-from-prefill";
import { DEFAULT_BASE, worktreeCheckout, type WorktreeChoice } from "./worktree-fields";

const keyOf = (pick: StartFromPick | undefined): string =>
  pick === undefined
    ? ""
    : pick.kind === "branch"
      ? `branch:${pick.ref}`
      : pick.kind === "issue"
        ? `issue:${pick.issue.number}`
        : `pr:${pick.pr.number}`;

/**
 * Chat's Start from and the worktree it implies: an issue names the new branch from itself on the
 * default base until the person edits the fields; a PR or a branch owns the checkout.
 */
export function useChatStartFrom(
  repoPath: string,
  [worktree, setWorktree]: readonly [WorktreeChoice, (next: WorktreeChoice) => void],
) {
  const startFrom = useStartFrom(repoPath);
  const pick = startFrom.pick;
  const [editedFor, setEditedFor] = useState<string>();
  const named =
    pick?.kind === "issue" && editedFor !== keyOf(pick)
      ? {
          ...worktree,
          name: issueBranchName(pick.issue.number, pick.issue.title),
          base: DEFAULT_BASE,
        }
      : worktree;
  return {
    ...startFrom,
    worktree: named,
    setWorktree: (next: WorktreeChoice) => {
      setWorktree(next);
      setEditedFor(keyOf(pick));
    },
    ownsCheckout: pick?.kind === "pr" || pick?.kind === "branch",
  };
}

/** The new worktree's request: on a picked branch as it is, else the fields' branch. */
export const startFromCheckout = (
  pick: StartFromPick | undefined,
  worktree: WorktreeChoice,
  machine: string | undefined,
): CheckoutRequest =>
  pick?.kind === "branch"
    ? {
        kind: "newWorktree",
        branch: branchOfRef(pick.ref),
        base: pick.ref,
        ...(machine === undefined ? {} : { hostId: HostId.make(machine) }),
      }
    : worktreeCheckout({ ...worktree, machine });

/** Why a picked PR can't start from what else the form holds; `undefined` when it can. */
export const prStartBlocker = (
  pick: StartFromPick | undefined,
  held: { readonly machine: boolean; readonly attachments: number; readonly also: number },
): string | undefined =>
  pick?.kind !== "pr"
    ? undefined
    : held.machine
      ? "A pull request is checked out on this computer. Pick This computer under Machine, or start from its branch."
      : held.attachments > 0
        ? "Attached files don't go with a pull request's checkout yet: remove them, or send them in the thread."
        : held.also > 0
          ? "A pull request's checkout works in its own repository alone: remove the others under Also uses."
          : undefined;

/**
 * A Chat started from a PR: its head checked out as Check out a PR does (a new worktree, someone
 * else's code marked untrusted, a thread that follows the PR), then the form's model, mode and
 * words.
 */
export async function startOnPullRequest(
  api: Pick<Api, "prCheckout" | "setModel" | "setMode" | "send">,
  projectRoot: string,
  pr: StartFromItem,
  choice: { readonly model: ModelRef; readonly mode: PermissionMode; readonly text: string },
): Promise<Thread> {
  const thread = await api.prCheckout(projectRoot, pr.number, pr.repo);
  await api.setModel(thread.id, choice.model);
  await api.setMode(thread.id, choice.mode);
  if (choice.text.trim() !== "") await api.send(thread.id, { text: choice.text.trim() });
  return thread;
}

/** What the Checkout section says of a pick, and why a PR can't start yet. */
export function StartFromCheckoutNote({
  pick,
  blocker,
}: {
  pick: StartFromPick | undefined;
  blocker: string | undefined;
}) {
  const line =
    pick?.kind === "pr"
      ? `A new worktree on #${pick.pr.number}'s branch, and a thread that follows the pull request.`
      : pick?.kind === "branch"
        ? `A new worktree on ${branchOfRef(pick.ref)}.`
        : pick?.kind === "issue"
          ? `Branch named from #${pick.issue.number}.`
          : undefined;
  return (
    <>
      {line !== undefined && (
        <p data-testid="start-from-checkout" className="text-meta text-muted-foreground">
          {line}
        </p>
      )}
      {blocker !== undefined && (
        <p role="alert" className="text-meta text-destructive">
          {blocker}
        </p>
      )}
    </>
  );
}
