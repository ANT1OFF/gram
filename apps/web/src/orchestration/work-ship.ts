import type { MergeStrategy, ShipSettings, ThreadId, WorkspaceId } from "@gram/contracts";
import { create } from "zustand";

import { errorMessage } from "@/api/errors";
import type { Api } from "@/api/types";
import { useThreadsStore } from "@/stores/threads";

import { openPrOf, type ReviewablePr, type ReviewStage } from "./work-review";

/** One pull request the Ship sheet offers. */
export interface ShipItem {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly pr: ReviewablePr;
  /** Whether a person said it looks good. */
  readonly stage: ReviewStage;
}

/** Where one pull request stands in a ship: `problem` says why it did not go. */
export type ShipState =
  | { readonly at: "waiting" | "merging" | "merged" }
  | { readonly at: "failed"; readonly problem: string };

interface ShipRun {
  readonly items: readonly ShipItem[];
  readonly states: Readonly<Record<string, ShipState>>;
  readonly running: boolean;
}

interface ShipStore {
  /** The workspace whose sheet is open. */
  readonly open: WorkspaceId | undefined;
  /** By workspace id: kept when the sheet closes, since shipping goes on. */
  readonly runs: Readonly<Record<string, ShipRun>>;
  show: (workspaceId: WorkspaceId) => void;
  close: () => void;
}

export const useShipStore = create<ShipStore>()((set) => ({
  open: undefined,
  runs: {},
  show: (open) =>
    set((s) => {
      const run = s.runs[open];
      if (run === undefined || run.running) return { open };
      const { [open]: _done, ...runs } = s.runs;
      return { open, runs };
    }),
  close: () => set({ open: undefined }),
}));

/** What the orchestrator is told once they are merged, with the person's own instructions. */
export const shippedMessage = (items: readonly ShipItem[], after: string): string =>
  [
    `I merged ${items.length === 1 ? "this pull request" : "these pull requests"}:`,
    items.map(({ title, pr }) => `- ${title} (${pr.pr.url})`).join("\n"),
    after.trim(),
  ].join("\n\n");

/**
 * Merges `items` one after another, each only at the commit the person was shown, and goes on past
 * one that fails. Then sends the workspace's own next step to its orchestrator, if it has one.
 */
export async function ship(
  api: Pick<Api, "prMerge" | "prMergeOptions" | "send">,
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
  const merged: ShipItem[] = [];
  for (const item of items) {
    mark(item, { at: "merging" });
    try {
      const now = openPrOf(useThreadsStore.getState().byId[item.threadId]);
      if (now !== undefined && now.head !== item.pr.head) {
        throw new Error("It changed since you looked at it. Look again before you ship it.");
      }
      const strategy = await strategyFor(api, item.threadId, settings.strategy);
      await api.prMerge(item.threadId, strategy, false, item.pr.head);
      merged.push(item);
      mark(item, { at: "merged" });
    } catch (error) {
      mark(item, { at: "failed", problem: errorMessage(error) });
    }
  }
  const after = settings.after?.trim() ?? "";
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
