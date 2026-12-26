import type { ShipSettings, WorkspaceId } from "@gram/contracts";
import { Check, CircleAlert, Clock, Rocket } from "lucide-react";
import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { useServes } from "@/api/use-serves";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useShortcut } from "@/keyboard/registry";
import { useShortcutHint, withHint } from "@/keyboard/use-shortcut-hint";
import { cn } from "@/lib/utils";
import { Spinner } from "@/motion";
import { useServerSettings } from "@/settings-sync/store";
import { useSaveSettings } from "@/settings/use-save-settings";
import { useLayoutStore } from "@/stores/layout";
import { useThreadsStore } from "@/stores/threads";
import { Sheet } from "@/thread/dialog-shell";
import { useThreadDialogs } from "@/thread/thread-dialogs-store";

import { openBesideFrom } from "./beside-store";
import { useWorkspaces } from "./use-orchestration";
import { reviewablePr, reviewStage, useLooksGood } from "./work-review";
import { forShipment, ship, useShipStore, type ShipItem, type ShipState } from "./work-ship";
import { useWorkerGroups } from "./workers-panel";

const NO_SHIP: ShipSettings = {};

/** A workspace's pull requests a person can ship now, those that look good first. */
export function useShipItems(workspaceId: WorkspaceId): readonly ShipItem[] {
  const { groups } = useWorkerGroups(workspaceId);
  const summaries = useThreadsStore(
    useShallow((s) =>
      groups
        .flatMap((group) => group.rows)
        .map((row) => s.byId[row.threadId])
        .filter((summary) => reviewablePr(summary) !== undefined),
    ),
  );
  const approved = useLooksGood();
  return useMemo(() => {
    const byId = new Map(summaries.map((summary) => [summary?.thread.id, summary]));
    const items = groups
      .flatMap((group) => group.rows)
      .flatMap((row): ShipItem[] => {
        const summary = byId.get(row.threadId);
        const pr = reviewablePr(summary);
        const stage = reviewStage(summary, approved);
        return pr === undefined || stage === undefined
          ? []
          : [{ threadId: row.threadId, title: row.title, pr, stage }];
      });
    return [
      ...items.filter((item) => item.stage === "ship"),
      ...items.filter((item) => item.stage === "review"),
    ];
  }, [groups, summaries, approved]);
}

/** Ship for one workspace, wherever it stands. */
export function ShipButton({
  workspaceId,
  className,
}: {
  workspaceId: WorkspaceId;
  className?: string | undefined;
}) {
  const items = useShipItems(workspaceId);
  const ready = items.filter((item) => item.stage === "ship").length;
  const pinned = useServes("pr.mergeReviewed");
  const run = useShipStore((s) => s.runs[workspaceId]);
  const workOpen = useLayoutStore((s) => s.workOpen);
  const keys = useShortcutHint("work.ship");
  const show = () => useShipStore.getState().show(workspaceId);
  const running = run?.running === true;
  const offered = pinned && (ready > 0 || running);
  useShortcut(
    { id: "work.ship", keys: "s", label: "Ship", group: "Navigation", run: show },
    offered,
  );
  if (!offered) return null;
  const done = Object.values(run?.states ?? {}).filter(
    ({ at }) => at !== "waiting" && at !== "merging",
  ).length;
  return (
    <Button
      size="xs"
      variant={workOpen || running ? "outline" : "default"}
      data-testid="ship"
      title={withHint("Merge what looks good", keys)}
      className={cn("shrink-0 tabular-nums", className)}
      onClick={show}
    >
      {running ? `Shipping ${done + 1} of ${run.items.length}` : `Ship ${ready}`}
    </Button>
  );
}

/** The Ship sheet: what goes, where to, and how each one went. */
export function ShipSheet() {
  const open = useShipStore((s) => s.open);
  const [last, setLast] = useState(open);
  if (open !== undefined && open !== last) setLast(open);
  const close = useShipStore((s) => s.close);
  return (
    <Sheet
      open={open !== undefined}
      onClose={close}
      title="Ship"
      bottom
      short
      testId="ship-sheet"
      className="flex flex-col gap-4 p-4"
    >
      {last !== undefined && <ShipBody key={last} workspaceId={last} onClose={close} />}
    </Sheet>
  );
}

function ShipBody({ workspaceId, onClose }: { workspaceId: WorkspaceId; onClose: () => void }) {
  const api = useApi();
  const save = useSaveSettings();
  const orchestrator = useWorkspaces().find((each) => each.workspace.id === workspaceId)?.workspace
    .orchestratorThreadId;
  const settings = useServerSettings((s) => s.settings?.work?.ship?.[workspaceId]) ?? NO_SHIP;
  const only = useShipStore((s) => s.only);
  const offered = forShipment(useShipItems(workspaceId), only);
  const run = useShipStore((s) => s.runs[workspaceId]);
  const [picks, setPicks] = useState<Readonly<Record<string, boolean>>>({});
  const [after, setAfter] = useState(settings.after ?? "");
  const items = run?.items ?? offered;
  const picked = (item: ShipItem) => picks[item.pr.key] ?? item.stage === "ship";
  const going = offered.filter(picked);
  const bases = [...new Set(items.flatMap(({ pr }) => pr.pr.baseRef ?? []))];

  const start = () => {
    const next: ShipSettings = {
      ...(settings.strategy === undefined ? {} : { strategy: settings.strategy }),
      ...(after.trim() === "" ? {} : { after: after.trim() }),
    };
    if (next.after !== settings.after) {
      save({ work: { ship: { [workspaceId]: next } } }).catch((error: unknown) =>
        useThreadDialogs.getState().fail(`Couldn't keep the next step: ${errorMessage(error)}`),
      );
    }
    void ship(api, workspaceId, going, next, orchestrator);
  };
  const look = (item: ShipItem) => {
    onClose();
    if (orchestrator !== undefined) openBesideFrom(orchestrator, item.threadId);
  };

  if (items.length === 0) {
    return <p className="text-body text-muted-foreground">Nothing to ship.</p>;
  }
  return (
    <>
      <ul className="flex flex-col gap-1" aria-label="Pull requests">
        {items.map((item) => (
          <ShipRow
            key={item.threadId}
            item={item}
            state={run?.states[item.threadId]}
            picked={picked(item)}
            onPick={(on) => setPicks((all) => ({ ...all, [item.pr.key]: on }))}
            onLook={() => look(item)}
          />
        ))}
      </ul>
      {run === undefined ? (
        <>
          <label className="flex flex-col gap-1.5 text-body">
            Then ask the orchestrator to
            <Input
              data-testid="ship-after"
              placeholder="For example: deploy, and check it works"
              value={after}
              maxLength={4_000}
              onChange={(event) => setAfter(event.target.value)}
            />
          </label>
          <div className="flex items-center gap-3">
            <Button
              data-testid="ship-go"
              size="sm"
              disabled={going.length === 0}
              autoFocus
              onClick={start}
            >
              <Rocket aria-hidden />
              {going.length === 1 ? "Ship 1" : `Ship ${going.length}`}
            </Button>
            <span data-testid="ship-where" className="min-w-0 text-meta text-muted-foreground">
              Merges into {bases.length === 0 ? "the main branch" : bases.join(" and ")}. If that
              deploys by itself, this goes live.
            </span>
          </div>
        </>
      ) : (
        !run.running && (
          <Button data-testid="ship-done" size="sm" className="self-start" onClick={onClose}>
            Done
          </Button>
        )
      )}
    </>
  );
}

function ShipRow({
  item,
  state,
  picked,
  onPick,
  onLook,
}: {
  item: ShipItem;
  state: ShipState | undefined;
  picked: boolean;
  onPick: (on: boolean) => void;
  onLook: () => void;
}) {
  const { number } = item.pr.pr;
  return (
    <li
      data-testid="ship-row"
      data-thread-id={item.threadId}
      data-state={state?.at}
      className="flex min-h-9 items-start gap-2 py-1 text-body"
    >
      <span className="flex h-lh w-4 shrink-0 items-center justify-center">
        {state === undefined ? (
          <Checkbox
            checked={picked}
            aria-label={`Ship ${item.title}`}
            onCheckedChange={(on) => onPick(on)}
          />
        ) : (
          <ShipMark state={state} />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <button
          type="button"
          className="flex min-w-0 items-baseline gap-1.5 rounded-sm text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onLook}
        >
          <span className="min-w-0 truncate">{item.title}</span>
          <span className="shrink-0 text-meta text-muted-foreground tabular-nums">#{number}</span>
        </button>
        {state?.at === "failed" && (
          <span role="alert" className="text-meta text-destructive">
            {state.problem}
          </span>
        )}
        {state?.at === "queued" && (
          <span className="text-meta text-muted-foreground">
            GitHub merges it later.
            {state.untold && " The orchestrator isn't told."}
          </span>
        )}
      </span>
      {state === undefined && item.stage === "review" && (
        <span className="shrink-0 text-meta leading-[1lh] text-muted-foreground">Not reviewed</span>
      )}
      {(state?.at === "merged" || state?.at === "queued") && (
        <span className="shrink-0 text-meta leading-[1lh] text-muted-foreground">
          {state.at === "merged" ? "Merged" : "Queued"}
        </span>
      )}
    </li>
  );
}

function ShipMark({ state }: { state: ShipState }) {
  switch (state.at) {
    case "waiting":
      return <span aria-label="Waiting" className="size-1.5 rounded-full bg-muted-foreground/50" />;
    case "merging":
      return <Spinner aria-label="Merging" className="size-icon-row" />;
    case "merged":
      return <Check aria-label="Merged" className="size-icon-row text-success" />;
    case "queued":
      return <Clock aria-label="Queued" className="size-icon-row text-muted-foreground" />;
    case "failed":
      return <CircleAlert aria-label="Failed" className="size-icon-row text-destructive" />;
  }
}
