import type { MergeStrategy, ShipSettings, ThreadId, WorkspaceId } from "@gram/contracts";
import { create } from "zustand";

import { errorMessage } from "@/api/errors";
import type { Api } from "@/api/types";
import { useThreadsStore } from "@/stores/threads";

import { openPrOf, reviewablePr, type ReviewablePr, type ReviewStage } from "./work-review";

/** One pull request the Ship sheet offers. */
export interface ShipItem {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly pr: ReviewablePr;
  /** Whether a person said it looks good. */
  readonly stage: ReviewStage;
}

/**
 * Where one pull request stands in a ship: `problem` says why it did not go, and `untold` that the
 * next step was sent without it, or not at all.
 */
export type ShipState =
  | { readonly at: "waiting" | "merging" | "merged" }
  | { readonly at: "queued"; readonly untold: boolean }
  | { readonly at: "failed"; readonly problem: string };

interface ShipRun {
  readonly items: readonly ShipItem[];
  readonly states: Readonly<Record<string, ShipState>>;
  readonly running: boolean;
}

interface ShipStore {
  readonly open: WorkspaceId | undefined;
  readonly runs: Readonly<Record<string, ShipRun>>;
  readonly only: string | undefined;
  show: (workspaceId: WorkspaceId, only?: string) => void;
  close: () => void;
}

export const useShipStore = create<ShipStore>()((set) => ({
  open: undefined,
  runs: {},
  only: undefined,
  show: (open, only) =>
    set((s) => {
      const run = s.runs[open];
      if (run === undefined || run.running) return { open, only };
      const { [open]: _done, ...runs } = s.runs;
      return { open, runs, only };
    }),
  close: () => set({ open: undefined, only: undefined }),
}));

/** A handoff from review names exactly one approved PR at one commit. A new push
 * or a withdrawn review leaves the sheet empty until it is reviewed again. */
export function forShipment(
  items: readonly ShipItem[],
  only: string | undefined,
): readonly ShipItem[] {
  if (only === undefined) return items;
  const item = items.find((each) => each.pr.key === only && each.stage === "ship");
  return item === undefined ? [] : [item];
}

/** What the orchestrator is told once they are merged, with the person's own instructions. */
export const shippedMessage = (items: readonly ShipItem[], after: string): string =>
  [
    `I merged ${items.length === 1 ? "this pull request" : "these pull requests"}:`,
    items.map(({ title, pr }) => `- ${title} (${pr.pr.url})`).join("\n"),
    after.trim(),
  ].join("\n\n");

/**
 * Merges `items` one after another, each only while it stands as the person was shown it, and goes
 * on past one that fails. Then sends the workspace's own next step to its orchestrator, if it has
 * one, naming only what GitHub has merged: a merge queue takes a pull request and merges it later.
 */
export async function ship(
  api: Pick<Api, "prMergeReviewed" | "prMergeOptions" | "send">,
  workspaceId: WorkspaceId,
  items: readonly ShipItem[],
  settings: ShipSettings,
  orchestrator: ThreadId | undefined,
): Promise<void> {
  if (useShipStore.getState().runs[workspaceId]?.running === true || items.length === 0) return;
  const patch = (change: (run: ShipRun) => ShipRun) =>
    useShipStore.setState((s) => {
      const run = s.runs[workspaceId] ?? { items, states: {}, running: true };
      return { runs: { ...s.runs, [workspaceId]: change(run) } };
    });
  const mark = (item: ShipItem, state: ShipState) =>
    patch((run) => ({ ...run, states: { ...run.states, [item.threadId]: state } }));
  patch(() => ({
    items,
    states: Object.fromEntries(items.map((item) => [item.threadId, { at: "waiting" }])),
    running: true,
  }));
  const after = settings.after?.trim() ?? "";
  const merged: ShipItem[] = [];
  for (const item of items) {
    mark(item, { at: "merging" });
    try {
      const strategy = await strategyFor(api, item.threadId, settings.strategy);
      const changed = changedSince(item);
      if (changed !== undefined) throw new Error(changed);
      const done = await api.prMergeReviewed(item.threadId, strategy, item.pr.head);
      if (done.merged) merged.push(item);
      mark(item, done.merged ? { at: "merged" } : { at: "queued", untold: after !== "" });
    } catch (error) {
      mark(item, { at: "failed", problem: errorMessage(error) });
    }
  }
  try {
    if (after !== "" && merged.length > 0 && orchestrator !== undefined) {
      await api.send(orchestrator, { text: shippedMessage(merged, after) });
    }
  } catch (error) {
    useThreadsStore.getState().applyEvent({
      type: "notify",
      kind: "error",
      title: "Merged, but couldn't tell the orchestrator what to do next",
      body: errorMessage(error),
    });
  } finally {
    patch((run) => ({ ...run, running: false }));
  }
}

const changedSince = ({ threadId, pr }: ShipItem): string | undefined => {
  const summary = useThreadsStore.getState().byId[threadId];
  if (reviewablePr(summary)?.key === pr.key) return undefined;
  return openPrOf(summary)?.key === pr.key
    ? "It isn't ready any more. Its checks, its review or how it merges changed."
    : "It changed since you looked at it. Look again before you ship it.";
};

const strategyFor = async (
  api: Pick<Api, "prMergeOptions">,
  threadId: ThreadId,
  wanted: MergeStrategy | undefined,
): Promise<MergeStrategy> => {
  const { strategies } = await api.prMergeOptions(threadId);
  const strategy = wanted !== undefined && strategies.includes(wanted) ? wanted : strategies[0];
  if (strategy === undefined) {
    throw new Error("This repository allows none of squash, merge commits or rebase.");
  }
  return strategy;
};
