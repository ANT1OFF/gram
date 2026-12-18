import {
  FEATURE_STATIONS,
  STATION_LABELS,
  type FeatureStation,
  type OrchestratorLedger,
  type ThreadId,
  type WorkspaceId,
} from "@gram/contracts";
import { Hand, Layers } from "lucide-react";
import { memo, useCallback, useRef, type MouseEvent, type ReactNode } from "react";

import { Hint } from "@/components/hint";
import { formatStamp } from "@/lib/time";
import { useNow } from "@/lib/use-now";
import { BoardJob, useBoardJob } from "@/thread/worker-jobs";
import { cn } from "@/lib/utils";
import type { RowPlace } from "@/lib/virtual-rows";
import { FeatureMenu, PausedBadge } from "@/orchestration/feature-sheet";
import { RAIL_TONES } from "@/orchestration/rail-tones";
import { openFeatureSheet } from "@/orchestration/feature-sheet-store";
import { HeldBriefChip } from "@/orchestration/held-brief";
import { reportOrOutcome } from "@/orchestration/question-card-model";
import {
  ledgerWorkerOf,
  shownPrNumbers,
  useWorkerPrChips,
  WorkerPrChips,
} from "@/orchestration/overview-pr-chips";
import type { PrChip as RowPrChip } from "@/orchestration/overview-pr-chips-model";
import {
  nowBesidePrs,
  overlapHint,
  stageBehind,
  type lineStage,
  type RailRow,
  type RailWorker,
} from "@/orchestration/rail-model";
import { stageTitle, stepperModel } from "@/orchestration/stage-model";
import { StageStepper } from "@/orchestration/stage-stepper";
import type { useSetStage } from "@/orchestration/use-board-actions";
import { OwnerMark } from "./board-people";
import { StatusDot } from "@/orchestration/status-dot";
import { useOrchestratorLedgerSelect } from "@/orchestration/use-orchestration";
import { useFeatureSummary } from "@/orchestration/use-feature-cards";
import {
  MachineMarker,
  ThreadMachineMarker,
  useThreadHost,
  useThreadSent,
} from "@/thread/machine-marker";

/**
 * The grid's four columns, shared by its heads and every row so the cells line up. The table fills
 * the Board's column, so a wide window leaves no dead gutter after it: the stage bar keeps its
 * fixed 8 rem, and the words share the rest, Now (its state and latest report line) the most, then
 * the task's name, then the PR's chips and words.
 */
export const GRID_COLUMNS =
  "grid grid-cols-[minmax(10rem,2fr)_8rem_minmax(12rem,3fr)_minmax(7rem,1fr)] gap-x-6";

const HINT_MS = 200;

/** The column heads over the rows. */
export function GridHeads() {
  return (
    <div
      aria-hidden
      data-testid="board-grid-heads"
      className="sticky top-0 z-10 border-b border-border bg-thread px-4 py-1.5 text-meta text-muted-foreground"
    >
      <div className={GRID_COLUMNS}>
        <span>Task</span>
        <span>Stage</span>
        <span>Now</span>
        <span>Pull request</span>
      </div>
    </div>
  );
}

/**
 * The stage bar: five joined segments, one per station, filled up to where the work stands, with
 * the station's name under it. The bar alone read as a graphic with no legend: the Now cell says
 * what the worker does ("Running · tests"), not how far the work has come. The name is quiet, in
 * the row's second line, so a column of rows still reads as bars first. It says progress, not
 * state: steps behind are grey, the one it stands on is the accent (the current place) and stands
 * taller than the rest, and the worker's state stays with its dot and words in the Now cell, so
 * the bar never adds a second amber or red (DESIGN.md: one meaning per status colour). Steps ahead
 * take border-strong in full, so each segment holds the 3:1 a graphic needs on a light page.
 */
export function StationSteps({ station }: { station: FeatureStation }) {
  const at = FEATURE_STATIONS.indexOf(station);
  const name = `${STATION_LABELS[station]}, step ${at + 1} of ${FEATURE_STATIONS.length}`;
  return (
    <Hint
      label={name}
      delay={HINT_MS}
      render={
        <span
          role="img"
          aria-label={name}
          data-testid="grid-stage"
          data-station={station}
          className="flex min-w-0 flex-col"
        />
      }
    >
      <span aria-hidden className="flex h-lh items-center text-reading">
        <span
          data-testid="grid-stage-bar"
          className="flex h-2.5 w-full max-w-32 items-center gap-0.5"
        >
          {FEATURE_STATIONS.map((each, index) => (
            <i
              key={each}
              data-step={index < at ? "done" : index === at ? "current" : "upcoming"}
              className={cn(
                "h-1.5 flex-1 transition-colors duration-(--dur-base) first:rounded-s-full last:rounded-e-full",
                index < at
                  ? "bg-muted-foreground"
                  : index === at
                    ? "h-2.5 rounded-full bg-primary"
                    : "bg-border-strong",
              )}
            />
          ))}
        </span>
      </span>
      <span
        aria-hidden
        data-testid="grid-stage-name"
        className="truncate text-meta text-muted-foreground"
      >
        {STATION_LABELS[station]}
      </span>
    </Hint>
  );
}

function PrCell({ worker, chips }: { worker: RailWorker; chips: readonly RowPrChip[] }) {
  const first = chips[0];
  if (first === undefined) {
    return (
      <span
        data-testid="grid-pr-none"
        title="No PR yet"
        className="pt-px text-meta text-muted-foreground"
      >
        <span aria-hidden>—</span>
        <span className="sr-only">No PR yet</span>
      </span>
    );
  }
  const { checks, review, merge } = first.marks;
  const words = [
    ...(checks === undefined || checks.kind === "none" || checks.kind === "unknown"
      ? []
      : [checks]),
    ...(review === undefined ? [] : [review]),
    ...(merge === undefined ? [] : [merge]),
  ];
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <WorkerPrChips
        threadId={worker.threadId}
        cardPrs={worker.prs}
        chips={chips}
        className="min-w-0"
      />
      {words.length > 0 && (
        <span
          data-testid="grid-pr-state"
          className="line-clamp-2 min-w-0 text-meta break-words text-muted-foreground"
        >
          {words.map((mark, index) => (
            <span key={mark.word}>
              {index > 0 && " · "}
              {mark.word}
            </span>
          ))}
        </span>
      )}
    </div>
  );
}

function Status({ tone, now }: { tone: RailWorker["tone"]; now: string }) {
  const { label } = RAIL_TONES[tone];
  const rest = now.replace(new RegExp(`^${label}\\s*(?:·\\s*)?`, "iu"), "");
  return (
    <span className="line-clamp-2 min-w-0 flex-[1_1_6rem] break-words">
      <span
        data-testid="rail-status"
        className={cn(
          "font-medium",
          tone === "needs"
            ? "text-status-needs"
            : tone === "error"
              ? "text-destructive"
              : "text-foreground/80",
        )}
      >
        {label}
      </span>
      {rest !== "" && (
        <>
          <span className="text-muted-foreground"> · </span>
          <span data-testid="rail-now" className="text-muted-foreground">
            {rest}
          </span>
        </>
      )}
    </span>
  );
}

function NowCell({
  workspaceId,
  worker,
  station,
  asking,
  shown,
  onOpen,
}: {
  workspaceId: WorkspaceId;
  worker: RailWorker;
  station: FeatureStation;
  asking: boolean;
  shown: readonly { readonly number: number }[];
  onOpen: (threadId: ThreadId, event: MouseEvent) => void;
}) {
  const tone = RAIL_TONES[worker.tone];
  const job = useBoardJob(worker.threadId);
  const lead = job?.active && !asking && worker.tone !== "needs" && worker.tone !== "error";
  const overlap = overlapHint(worker);
  const hint = [
    worker.title,
    ...(job ? [job.title, job.tail] : []),
    ...(lead || worker.waiting === undefined ? [] : [worker.waiting.hint]),
    ...(asking ? ["Click to answer in the Inbox"] : []),
  ].join("\n");
  const report = useLatestReport(workspaceId, worker.threadId);
  return (
    <div
      data-testid="rail-worker"
      data-thread-id={worker.threadId}
      data-station={station}
      data-tone={worker.tone}
      data-asking={asking || undefined}
      className="flex min-w-0 flex-col gap-0.5 text-meta"
    >
      <div className="flex min-w-0 items-start gap-1.5">
        <Hint
          label={hint}
          delay={HINT_MS}
          render={
            <button
              type="button"
              data-testid="rail-worker-open"
              onClick={(event) => onOpen(worker.threadId, event)}
              aria-label={`${worker.title}, ${tone.label}, ${lead ? job.title : worker.now}`}
              className="flex min-w-0 items-start gap-2 rounded-sm text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            />
          }
        >
          <span className="flex h-lh shrink-0 items-center">
            <StatusDot state={worker.tone} data-testid="rail-dot" />
          </span>
          {lead ? (
            <BoardJob job={job} />
          ) : (
            <Status tone={worker.tone} now={nowBesidePrs(worker.now, shown)} />
          )}
        </Hint>
        {overlap !== undefined && (
          <Hint
            label={overlap}
            render={
              <span
                data-testid="rail-overlap"
                className="flex h-lh shrink-0 items-center text-muted-foreground"
              />
            }
          >
            <Layers aria-hidden className="size-icon-row" />
            <span className="sr-only">{overlap}</span>
          </Hint>
        )}
      </div>
      {job && !lead && (
        <div className="min-w-0 pl-4">
          <BoardJob job={job} />
        </div>
      )}
      {report !== undefined && !lead && (
        <p
          data-testid="grid-report"
          title={report.summary}
          className="line-clamp-2 min-w-0 pl-4 break-words text-muted-foreground"
        >
          <time dateTime={new Date(report.at).toISOString()} className="tabular-nums">
            {formatStamp(report.at)}
          </time>
          {" · "}
          {report.summary}
        </p>
      )}
    </div>
  );
}

/** A worker's latest report from its workspace's ledger, if it has made one. */
export function useLatestReport(
  workspaceId: WorkspaceId,
  threadId: ThreadId | undefined,
): { readonly summary: string; readonly at: number } | undefined {
  const select = useCallback(
    (ledger: OrchestratorLedger) => {
      const report = ledgerWorkerOf(ledger, threadId)?.lastReport;
      return report === undefined || report.summary.trim() === ""
        ? undefined
        : reportOrOutcome({ summary: report.summary, at: report.at }, ledger.questions ?? []);
    },
    [threadId],
  );
  return useOrchestratorLedgerSelect(workspaceId, select).data;
}

function WorkerCells({
  workspaceId,
  worker,
  station,
  stageCell,
  asking,
  onOpen,
}: {
  workspaceId: WorkspaceId;
  worker: RailWorker;
  station: FeatureStation;
  stageCell?: ReactNode;
  asking: boolean;
  onOpen: (threadId: ThreadId, event: MouseEvent) => void;
}) {
  const chips = useWorkerPrChips(worker.threadId, worker.prs);
  return (
    <>
      {stageCell ?? <StationSteps station={station} />}
      <NowCell
        workspaceId={workspaceId}
        worker={worker}
        station={station}
        asking={asking}
        shown={shownPrNumbers(chips)}
        onOpen={onOpen}
      />
      <PrCell worker={worker} chips={chips} />
    </>
  );
}

const placedWorkers = (row: RailRow) =>
  FEATURE_STATIONS.flatMap((station) => row.cells[station].map((worker) => ({ worker, station })));

function GridRow({ sub = false, children }: { sub?: boolean; children: ReactNode }) {
  return (
    <div
      className={cn(GRID_COLUMNS, "items-start", sub ? "border-t border-border/40 py-1.5" : "py-2")}
    >
      {children}
    </div>
  );
}

function SubTask({ children, threadId }: { children: ReactNode; threadId?: ThreadId | undefined }) {
  return (
    <span className="flex min-w-0 items-start gap-1.5 pl-3 text-meta text-foreground/80">
      <span aria-hidden className="mt-1.5 h-px w-2 shrink-0 bg-border-strong" />
      <span className="flex min-w-0 flex-col">
        <span className="line-clamp-2 min-w-0 break-words">{children}</span>
        {threadId !== undefined && (
          <ThreadMachineMarker threadId={threadId} delay={HINT_MS} testId="rail-machine" />
        )}
      </span>
    </span>
  );
}

/** The stage a line draws (`lineStage`): the feature's own or its group's. */
export type LineStage = NonNullable<ReturnType<typeof lineStage>>;

type SetStage = ReturnType<typeof useSetStage>;

function useLineReportAt(workspaceId: WorkspaceId, row: RailRow): number | undefined {
  const workers = row.card.workers;
  const select = useCallback(
    (ledger: OrchestratorLedger) => {
      let latest: number | undefined;
      for (const worker of workers) {
        const at = ledgerWorkerOf(ledger, worker.threadId)?.lastReport?.at;
        if (at !== undefined && (latest === undefined || at > latest)) latest = at;
      }
      return latest;
    },
    [workers],
  );
  return useOrchestratorLedgerSelect(workspaceId, select).data;
}

function PlanCell({
  workspaceId,
  row,
  stage: { stage, target },
  setStage,
}: {
  workspaceId: WorkspaceId;
  row: RailRow;
  stage: LineStage;
  setStage: SetStage | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const model = stepperModel(stage, useNow(true, ref, 60_000));
  const behind = stageBehind(stage, useLineReportAt(workspaceId, row));
  const subject = "group" in target ? target.group : row.title;
  return (
    <div
      ref={ref}
      data-testid="rail-plan"
      data-of={"group" in target ? "group" : "feature"}
      data-behind={behind || undefined}
      title={stageTitle(model)}
      className="flex min-w-0 flex-col gap-0.5 pt-0.5"
    >
      {model.steps !== undefined && (
        <StageStepper
          stage={stage}
          subject={subject}
          compact
          bare
          behind={behind}
          className="max-w-32"
          onSelect={
            setStage === undefined
              ? undefined
              : (name) => {
                  if (name !== stage.stage) void setStage(target, { stage: name });
                }
          }
        />
      )}
      <span data-testid="rail-plan-name" className="truncate text-meta text-muted-foreground">
        {model.current}
        {model.position !== undefined && (
          <span className="tabular-nums">{` · ${model.position}`}</span>
        )}
      </span>
      {behind && (
        <span data-testid="rail-plan-set" className="text-meta text-muted-foreground tabular-nums">
          set {formatStamp(stage.setAt)}
        </span>
      )}
    </div>
  );
}

/**
 * A feature in the grid. With one worker, or one held brief, it is one row; with more, a row for
 * the feature, then one for each.
 */
export const GridLine = memo(function GridLine({
  row,
  owners,
  ownerOf,
  stage,
  setStage,
  repos,
  asking,
  onOpen,
  place,
}: {
  row: RailRow;
  /** Whose work the line is, in words, on a Board more than one person's work is on. */
  owners?: string | undefined;
  /** Each worker's person's name, where the line's workers work for different people. */
  ownerOf?: ((threadId: ThreadId) => string | undefined) | undefined;
  /** The feature's or its group's stage, drawn in the Stage cell in place of the station bar. */
  stage?: LineStage | undefined;
  /** Moves the stage when a step is clicked; without it the plan only shows. */
  setStage?: SetStage | undefined;
  repos: boolean;
  asking: ReadonlySet<ThreadId>;
  onOpen: (threadId: ThreadId, event: MouseEvent) => void;
  place?: RowPlace | undefined;
}) {
  const summary = useFeatureSummary(row.card);
  const workers = placedWorkers(row);
  const single = workers.length + row.held.length === 1;
  const only = single ? workers[0] : undefined;
  const held = (each: RailRow["held"][number]) => (
    <ul aria-label={STATION_LABELS.briefed} className="col-span-2 min-w-0">
      <HeldBriefChip
        workspaceId={row.card.workspaceId}
        held={each}
        paused={row.card.paused === true}
      />
    </ul>
  );
  const needs = workers.filter(({ worker }) => worker.tone === "needs").length;
  const onlyHost = useThreadHost(only?.worker.threadId);
  const onlySent = useThreadSent(only?.worker.threadId);
  const plan =
    stage === undefined ? undefined : (
      <PlanCell workspaceId={row.card.workspaceId} row={row} stage={stage} setStage={setStage} />
    );
  return (
    <li
      ref={place?.ref}
      data-index={place?.["data-index"]}
      style={place?.style}
      data-testid="rail-row"
      data-layout="grid"
      data-feature={row.feature}
      data-reach={row.reach}
      data-finished={row.finished || undefined}
      aria-label={row.title}
      className={cn(
        "group/line px-4 hover:bg-sidebar-row-hover/50",
        row.finished && "opacity-70",
        place?.className,
      )}
    >
      <GridRow>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex min-w-0 items-start gap-1.5 text-reading font-medium">
            <button
              type="button"
              data-testid="rail-feature"
              title={
                workers.length > 1
                  ? `${row.feature} · ${workers.length} workers`
                  : `${row.title} · ${row.feature}`
              }
              onClick={() => openFeatureSheet(row.card.workspaceId, row.feature)}
              className="line-clamp-2 min-w-0 rounded-sm text-left break-words underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              {row.title}
            </button>
            {row.card.paused === true && <PausedBadge testId="rail-paused" />}
            {row.needs && (
              <Hand
                aria-label="Needs you"
                data-testid="rail-needs"
                className="mt-1 size-icon-row shrink-0 text-status-needs-mark"
              />
            )}
            <FeatureMenu
              row={row}
              className="ml-auto opacity-0 group-hover/line:opacity-100 focus-visible:opacity-100 data-[popup-open]:opacity-100"
            />
          </span>
          {(row.group !== undefined ||
            owners !== undefined ||
            summary !== undefined ||
            repos ||
            onlyHost !== undefined ||
            onlySent !== undefined) && (
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-meta">
              <MachineMarker
                hostId={onlyHost}
                sent={onlySent}
                delay={HINT_MS}
                testId="rail-machine"
              />
              {owners !== undefined && <OwnerMark text={owners} testId="rail-owners" />}
              {row.group !== undefined && (
                <span
                  data-testid="rail-group-tag"
                  title={`In ${row.group}`}
                  className="inline-flex min-w-0 items-center gap-1 text-muted-foreground"
                >
                  <Layers aria-hidden className="size-icon-row shrink-0" />
                  <span className="truncate">{row.group}</span>
                </span>
              )}
              {repos && (
                <span data-testid="rail-repos" className="truncate text-muted-foreground">
                  {row.projects.join(" · ")}
                </span>
              )}
              {summary !== undefined && (
                <span
                  data-testid="rail-summary"
                  title={summary}
                  className="line-clamp-1 min-w-0 basis-full text-foreground/80"
                >
                  {summary}
                </span>
              )}
            </span>
          )}
        </div>
        {only !== undefined ? (
          <WorkerCells
            workspaceId={row.card.workspaceId}
            worker={only.worker}
            station={only.station}
            stageCell={plan}
            asking={asking.has(only.worker.threadId)}
            onOpen={onOpen}
          />
        ) : single && row.held[0] !== undefined ? (
          <>
            {plan ?? <StationSteps station="briefed" />}
            {held(row.held[0])}
          </>
        ) : (
          <>
            {plan ?? <StationSteps station={FEATURE_STATIONS[row.reach] ?? "briefed"} />}
            <span data-testid="grid-workers" className="pt-px text-meta text-muted-foreground">
              {workers.length} {workers.length === 1 ? "worker" : "workers"}
              {needs > 0 && (
                <span className="text-status-needs">
                  {` · ${needs} ${needs === 1 ? "needs" : "need"} you`}
                </span>
              )}
              {row.held.length > 0 && ` · ${row.held.length} held`}
            </span>
            <span />
          </>
        )}
      </GridRow>
      {!single && (
        <ul aria-label={`Workers on ${row.title}`}>
          {workers.map(({ worker, station }) => (
            <li key={worker.threadId}>
              <GridRow sub>
                <SubTask threadId={worker.threadId}>
                  {worker.title}
                  {ownerOf?.(worker.threadId) !== undefined && (
                    <span className="text-muted-foreground">{` · ${ownerOf(worker.threadId)}`}</span>
                  )}
                </SubTask>
                <WorkerCells
                  workspaceId={row.card.workspaceId}
                  worker={worker}
                  station={station}
                  asking={asking.has(worker.threadId)}
                  onOpen={onOpen}
                />
              </GridRow>
            </li>
          ))}
          {row.held.map((each) => (
            <li key={each.id}>
              <GridRow sub>
                <SubTask>Held brief</SubTask>
                <StationSteps station="briefed" />
                {held(each)}
              </GridRow>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
});
