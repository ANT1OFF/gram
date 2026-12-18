import { PreviewCard } from "@base-ui/react/preview-card";
import {
  ledgerPrsOf,
  type FeatureCardPr,
  type OrchestratorLedger,
  type ThreadId,
} from "@gram/contracts";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  type CSSProperties,
  type MouseEvent,
  type Ref,
  type RefObject,
} from "react";

import { useApi } from "@/api/context";
import { openExternalUrl } from "@/api/open-external";
import { openPrPanel } from "@/components/git-badges";
import { PrGlyphCardEntry, threadPrEntries, type PrGlyphEntry } from "@/components/pr-glyph";
import { PrMarkIcon } from "@/components/pr-marks";
import { cn } from "@/lib/utils";
import { CARD_SURFACE } from "@/reviews/pr-display";
import { useThreadsStore } from "@/stores/threads";
import { useSame } from "@/stores/use-same";

import {
  chipsThatFit,
  foldMergedChips,
  MAX_PR_CHIPS,
  prChipsOf,
  type ChipLedger,
  type PrChip,
  type PrChipTone,
} from "./overview-pr-chips-model";
import { WorkerRunChip } from "./overview-run-chip";
import type { WatchedRun } from "./overview-run-chip-model";
import { useOrchestratorLedgerSelect } from "./use-orchestration";

const TONE: Record<PrChipTone, string> = {
  danger: "bg-transparent text-foreground ring-1 ring-border-strong ring-inset",
  warning: "bg-transparent text-foreground ring-1 ring-border-strong ring-inset",
  merged: "bg-transparent text-muted-foreground",
  plain: "bg-sidebar-row-hover text-muted-foreground",
};

type LedgerWorker = OrchestratorLedger["features"][number]["workers"][number];

const ledgerWorkerIndex = new WeakMap<OrchestratorLedger, ReadonlyMap<ThreadId, LedgerWorker>>();

/** O(1) lookup of a worker in a ledger snapshot, indexed once per immutable ledger object. */
export function ledgerWorkerOf(
  ledger: OrchestratorLedger | undefined,
  threadId: ThreadId | undefined,
): LedgerWorker | undefined {
  if (ledger === undefined || threadId === undefined) return undefined;
  let byThread = ledgerWorkerIndex.get(ledger);
  if (byThread === undefined) {
    const map = new Map<ThreadId, LedgerWorker>();
    for (const feature of ledger.features) {
      for (const worker of feature.workers) map.set(worker.threadId, worker);
    }
    ledgerWorkerIndex.set(ledger, map);
    byThread = map;
  }
  return byThread.get(threadId);
}

const NO_ENTRIES: readonly PrGlyphEntry[] = [];

/**
 * A worker's PR chips in the order its row shows them, from its thread, its card and its ledger
 * row: what `WorkerPrChips` draws, for a view that says what they don't.
 */
export function useWorkerPrChips(
  threadId: ThreadId,
  cardPrs: readonly FeatureCardPr[],
): readonly PrChip[] {
  const workspaceId = useThreadsStore((s) => s.byId[threadId]?.thread.workspaceId);
  const entries = useThreadsStore(
    useSame((s) => {
      const summary = s.byId[threadId];
      return summary === undefined ? NO_ENTRIES : threadPrEntries(summary.thread, summary.git);
    }),
  );
  const selectChipLedger = useCallback(
    (ledger: OrchestratorLedger): ChipLedger | undefined => {
      const worker = ledgerWorkerOf(ledger, threadId);
      if (worker === undefined) return undefined;
      return {
        prs: ledgerPrsOf(worker),
        worker: { state: worker.state, status: worker.status },
      };
    },
    [threadId],
  );
  const { data: chipLedger } = useOrchestratorLedgerSelect(workspaceId, selectChipLedger);
  return useMemo(() => prChipsOf(entries, cardPrs, chipLedger), [entries, cardPrs, chipLedger]);
}

/**
 * The PR numbers a worker's chips show, the first `max`; with `foldMerged`, the merged ones its
 * "N merged" count stands for too.
 */
export const shownPrNumbers = (
  chips: readonly PrChip[],
  foldMerged = false,
  max = MAX_PR_CHIPS,
): readonly { number: number }[] => {
  const folded = foldMerged ? foldMergedChips(chips) : undefined;
  const drawn = (folded?.chips ?? chips).slice(0, max);
  const counted =
    folded !== undefined && folded.merged > 0 ? chips.filter((chip) => chip.kind === "merged") : [];
  return [...drawn, ...counted].map((chip) => ({ number: chip.entry.number }));
};

interface WorkerPrChipsProps {
  threadId: ThreadId;
  cardPrs: readonly FeatureCardPr[];
  /** The chips, when the caller already has them (`useWorkerPrChips`). */
  chips?: readonly PrChip[] | undefined;
  card?: boolean;
  dense?: boolean;
  ghost?: boolean;
  ghostRef?: Ref<HTMLSpanElement> | undefined;
  foldMerged?: boolean;
  runs?: readonly WatchedRun[];
  /** Where the chips sit: under an overview row's name by default. */
  className?: string;
  /** Where they sit when it is measured: over their room in a wide row. */
  style?: CSSProperties | undefined;
  /**
   * What a click on its own PR does in place of opening its PR panel in the main view: in the
   * worker pane, its own PR tool, so the orchestrator stays.
   */
  onOpenOwn?: (() => void) | undefined;
  /**
   * Its own PR whose number something beside the chips already says (the worker pane's PR tab):
   * that chip keeps its marks and its name to a screen reader, and leaves the number out.
   */
  numberless?: number | undefined;
  /** How many chips the line they sit over has room for (`useChipsFit`): the rest fold into "+N". */
  fit?: ChipsFit | undefined;
  /** How many chips it draws at most before the rest fold into "+N". */
  max?: number;
}

/**
 * `card={false}` in the compact rail's flyout, itself a card: a chip's own card would sit outside it
 * and close it, so there the chip's name carries what its card would say. `dense`, on an overview
 * row's status line, 16 px tall, so the line keeps its height. `ghost` draws them unseen and
 * inert, to hold their room inside a row's button while the real ones sit over it; `ghostRef` is
 * that room's, for `useChipsFit`. `foldMerged` folds a run of merged PRs into one "N merged"
 * (`foldMergedChips`). `runs`, the workflow runs it watches while it waits, follow as one chip.
 */
export function WorkerPrChips({ chips: given, ...rest }: WorkerPrChipsProps) {
  return given !== undefined ? (
    <WorkerPrChipsView {...rest} chips={given} />
  ) : (
    <WorkerPrChipsLoaded {...rest} />
  );
}

function WorkerPrChipsLoaded(props: Omit<WorkerPrChipsProps, "chips">) {
  const chips = useWorkerPrChips(props.threadId, props.cardPrs);
  return <WorkerPrChipsView {...props} chips={chips} />;
}

function WorkerPrChipsView({
  threadId,
  chips,
  card = true,
  dense = false,
  ghost = false,
  ghostRef,
  foldMerged = false,
  runs = NO_RUNS,
  className = "pr-1.5 pb-1 pl-6",
  style,
  onOpenOwn,
  numberless,
  fit,
  max = MAX_PR_CHIPS,
}: Omit<WorkerPrChipsProps, "chips"> & { chips: readonly PrChip[] }) {
  if (chips.length === 0 && runs.length === 0) return null;
  const folded = foldMerged ? foldMergedChips(chips) : undefined;
  const open = folded?.chips ?? chips;
  const shown = open.slice(0, ghost || fit === undefined ? max : Math.min(max, fit.chips));
  const more = open.length - shown.length;
  const mergedCount = folded?.mergedChip !== undefined && (
    <span
      data-testid={ghost ? undefined : "overview-pr-merged"}
      data-fold={ghost ? "rest" : undefined}
      role={ghost ? undefined : "img"}
      aria-label={ghost ? undefined : `${folded.merged} merged pull requests`}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 px-0.5 text-meta text-muted-foreground tabular-nums",
        dense ? "h-4" : "h-5",
      )}
    >
      <PrMarkIcon group="state" mark={folded.mergedChip.marks.state} />
      {folded.merged} merged
    </span>
  );
  const moreText = more > 0 && (
    <span
      data-testid={ghost ? undefined : "overview-pr-more"}
      role={ghost ? undefined : "img"}
      aria-label={ghost ? undefined : morePrs(more)}
      title={ghost ? undefined : morePrs(more)}
      className={cn(PLUS, dense ? "h-4" : "h-5")}
    >
      +{more}
    </span>
  );
  if (ghost) {
    return (
      <span
        ref={ghostRef}
        aria-hidden
        data-folded={more}
        className={cn("invisible relative flex shrink-0 gap-1", className)}
      >
        {shown.map((chip) => (
          <span key={chip.entry.key} data-fold="chip" className={chipClass(chip, dense)}>
            <PrChipFace chip={chip} />
          </span>
        ))}
        {moreText}
        {mergedCount}
        {runs.length > 0 && (
          <span data-fold="rest" className="flex shrink-0">
            <WorkerRunChip runs={runs} dense={dense} ghost />
          </span>
        )}
        <span data-fold="plus" className={cn(PLUS, "absolute", dense ? "h-4" : "h-5")}>
          +{open.length}
        </span>
      </span>
    );
  }
  return (
    <div
      role="group"
      aria-label={
        chips.length === 0
          ? "Workflow runs"
          : runs.length === 0
            ? "Pull requests"
            : "Pull requests and workflow runs"
      }
      data-testid="overview-pr-chips"
      data-thread-id={threadId}
      className={cn("flex gap-1", dense ? "flex-nowrap" : "flex-wrap", className)}
      style={fit === undefined ? style : { ...style, maxWidth: fit.width }}
    >
      {shown.map((chip) => (
        <PrChipButton
          key={chip.entry.key}
          chip={chip}
          threadId={threadId}
          card={card}
          dense={dense}
          onOpenOwn={onOpenOwn}
          numbered={!(chip.entry.own && chip.entry.number === numberless)}
        />
      ))}
      {moreText}
      {mergedCount}
      <WorkerRunChip runs={runs} dense={dense} />
    </div>
  );
}

const NO_RUNS: readonly WatchedRun[] = [];

const morePrs = (more: number) => `${more} more pull ${more === 1 ? "request" : "requests"}`;

const width = (part: Element | null | undefined) => part?.getBoundingClientRect().width ?? 0;

const PLUS = "inline-flex shrink-0 items-center px-1 text-meta text-muted-foreground tabular-nums";

const chipClass = (chip: PrChip, dense: boolean) =>
  cn(
    "inline-flex cursor-default items-center gap-1 rounded-(--radius-sm) px-1.5 text-meta whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring",
    dense ? "h-4" : "h-5",
    TONE[chip.tone],
    chip.kind === "merged" && "px-0.5",
  );

function PrChipFace({ chip, numbered = true }: { chip: PrChip; numbered?: boolean }) {
  const { entry, marks } = chip;
  return (
    <>
      <PrMarkIcon group="state" mark={marks.state} data-state-glyph={marks.state.kind} />
      {chip.repo !== undefined && (
        <span
          data-pr-repo
          className={cn(
            "inline-grid max-w-16 grid-cols-[minmax(0,max-content)]",
            chip.kind === "draft" && "opacity-60",
          )}
        >
          <span className="truncate">{chip.repo}</span>
        </span>
      )}
      {numbered && (
        <span
          data-pr-number
          className={cn("font-mono text-meta tabular-nums", chip.kind === "draft" && "opacity-60")}
        >
          #{entry.number}
        </span>
      )}
      {marks.checks !== undefined &&
        marks.checks.kind !== "none" &&
        marks.checks.kind !== "unknown" && (
          <PrMarkIcon group="checks" mark={marks.checks} data-checks={marks.checks.kind} />
        )}
      <PrMarkIcon group="review" mark={marks.review} data-people-review={marks.review?.kind} />
      {chip.bot !== undefined && marks.bot !== undefined && (
        <PrMarkIcon group="bot" mark={marks.bot} data-review={chip.bot} />
      )}
      {chip.people > 0 && (
        <PrMarkIcon group="threads" mark={marks.threads} data-people={chip.people} />
      )}
      <PrMarkIcon group="merge" mark={marks.merge} />
    </>
  );
}

function PrChipButton({
  chip,
  threadId,
  card,
  dense,
  onOpenOwn,
  numbered,
}: {
  chip: PrChip;
  threadId: ThreadId;
  card: boolean;
  dense: boolean;
  onOpenOwn: (() => void) | undefined;
  numbered: boolean;
}) {
  const api = useApi();
  const { entry } = chip;
  const open = (event: MouseEvent) => {
    event.preventDefault();
    if (entry.own) (onOpenOwn ?? (() => openPrPanel(threadId)))();
    else void openExternalUrl(api, entry.url);
  };
  const { marks } = chip;
  const props = {
    "data-testid": "overview-pr-chip",
    "data-pr": entry.number,
    "data-tone": chip.tone,
    "data-state": chip.kind,
    "data-merge": marks.merge?.kind,
    "aria-label": chip.label,
    onClick: open,
    className: chipClass(chip, dense),
  };
  const body = <PrChipFace chip={chip} numbered={numbered} />;
  if (!card) {
    return (
      <button type="button" {...props}>
        {body}
      </button>
    );
  }
  return (
    <PreviewCard.Root>
      <PreviewCard.Trigger delay={250} render={<button type="button" />} {...props}>
        {body}
      </PreviewCard.Trigger>
      <PreviewCard.Portal>
        <PreviewCard.Positioner side="right" align="start" sideOffset={8} className="isolate z-50">
          <PreviewCard.Popup
            data-testid="overview-pr-card"
            data-surface="overlay"
            className={cn(
              CARD_SURFACE,
              "flex w-80 max-w-[calc(100vw-24px)] flex-col p-1 text-reading",
            )}
          >
            <PrGlyphCardEntry entry={entry} marks={chip.marks} onOpen={open} />
          </PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
  );
}

export interface ChipsFit {
  /** How many PR chips the line has room for, the rest in its "+N". */
  readonly chips: number;
  /** The line's room, which the chips drawn over it keep within. */
  readonly width: number;
}

/**
 * How many of a row's chips fit its line, measured on their unseen room (`ghost`, its `ghostRef`
 * this hook's `ghost`): the room draws each chip at its full width, and the real chips have the
 * width of the line it sits in. `roomRef` is set to that ghost too, for
 * whoever else measures it.
 */
export function useChipsFit(roomRef?: RefObject<HTMLSpanElement | null>): {
  ghost: (element: HTMLSpanElement | null) => void;
  fit: ChipsFit | undefined;
} {
  const [at, setAt] = useState<HTMLSpanElement | null>(null);
  const [fit, setFit] = useState<ChipsFit | undefined>(undefined);
  const ghost = useCallback(
    (element: HTMLSpanElement | null) => {
      if (roomRef !== undefined) roomRef.current = element;
      setAt(element);
    },
    [roomRef],
  );
  useLayoutEffect(() => {
    const line = at?.parentElement;
    if (at === null || line === null || line === undefined) return;
    const measure = () => {
      const parts = (fold: string) => [...at.querySelectorAll(`:scope > [data-fold="${fold}"]`)];
      const chips = parts("chip");
      const space = width(line);
      const chipsFit = chipsThatFit({
        chips: chips.map(width),
        floors: chips.map((chip) => width(chip) - width(chip.querySelector("[data-pr-repo]"))),
        rest: parts("rest").map(width),
        plus: width(parts("plus")[0]),
        gap: Number.parseFloat(getComputedStyle(at).columnGap) || 0,
        room: space,
        folded: Number(at.dataset["folded"] ?? 0),
      });
      setFit((was) =>
        was?.chips === chipsFit && was.width === space ? was : { chips: chipsFit, width: space },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(line);
    observer.observe(at);
    return () => observer.disconnect();
  }, [at]);
  return { ghost, fit: at === null ? undefined : fit };
}
