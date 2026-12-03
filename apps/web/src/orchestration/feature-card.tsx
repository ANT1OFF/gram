import {
  FEATURE_STATIONS,
  STATION_LABELS,
  type FeatureCard,
  type FeatureCardPr,
  type FeatureCardWorker,
  type FeatureStation,
  type StreamLine,
  type ThreadId,
} from "@gram/contracts";
import { Link } from "@tanstack/react-router";
import {
  CircleAlert,
  CircleCheck,
  CirclePause,
  CircleX,
  Columns3,
  Hand,
  type LucideIcon,
} from "lucide-react";
import { Fragment, use, type MouseEvent, type ReactNode } from "react";

import { useApi } from "@/api/context";
import { openExternalUrl } from "@/api/open-external";
import { Hint } from "@/components/hint";
import { prFactsOfCard } from "@/components/pr-facts";
import { Button } from "@/components/ui/button";
import { modelDisplayName } from "@/composer/models";
import { PrMarkIcon } from "@/components/pr-marks";
import { PR_STATE_DISPLAY, prMarksOf, prRefText, prTooltipOf } from "@/components/pr-marks-model";
import { formatStamp } from "@/lib/time";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { PulseOnce, Swap } from "@/motion";
import { useOpenThread } from "@/shell/thread-switcher";
import { ThreadMachineMarker } from "@/thread/machine-marker";
import { SavedWorkLine } from "@/thread/saved-work";
import { lostAt as machineLostAt, machineLostLine } from "@/thread/saved-work-words";
import { useThreadsStore } from "@/stores/threads";

import { useBesideLink } from "./beside-link";
import {
  calmCard,
  CardFactsContext,
  cardWorkerTone,
  stageLineShown,
  useCardWorkerTone,
} from "./card-tones";
import { openFeatureSheet } from "./feature-sheet-store";
import { HeldBriefLine } from "./held-brief";
import { peek } from "./peek-store";
import { StatusDot } from "./status-dot";
import { useFeatureSummary } from "./use-feature-cards";
import { quietCard } from "./stream-model";

const stationIndex = (station: FeatureStation) => FEATURE_STATIONS.indexOf(station);

const throughKey = (event: MouseEvent) => event.metaKey || event.ctrlKey || event.shiftKey;

/**
 * A worker's name, peeking at it in a sheet; ⌘/Ctrl-click or a middle click opens its full view
 * straight away, as the sheet's Open does.
 */
export function WorkerLink({
  threadId,
  children,
  className,
}: {
  threadId: ThreadId;
  children: ReactNode;
  className?: string;
}) {
  const open = useOpenThread();
  const beside = useBesideLink(threadId);
  return (
    <Link
      to="/t/$threadId"
      params={{ threadId }}
      data-testid="worker-link"
      className={cn(
        "min-w-0 truncate rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:focus-ring-inset focus-visible:underline",
        className,
      )}
      onClick={(event) => {
        beside(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        if (throughKey(event)) open(threadId);
        else {
          const title = event.currentTarget.textContent ?? "";
          peek({ kind: "worker", threadId, title }, event.currentTarget);
        }
      }}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        open(threadId);
      }}
    >
      {children}
    </Link>
  );
}

/**
 * `api#212` in the PR vocabulary: its state's glyph, the ref, then its checks. With the worker whose PR it is, it peeks at the PR in a sheet, and
 * ⌘/Ctrl-click opens it on GitHub straight away; without, it opens it on GitHub.
 */
export function PrChip({ pr, threadId }: { pr: FeatureCardPr; threadId?: ThreadId | undefined }) {
  const api = useApi();
  const facts = prFactsOfCard(pr);
  const marks = prMarksOf(facts);
  const label = prRefText(pr, { compact: true });
  const title = prTooltipOf(facts, marks);
  const name = [label, ...title.split("\n").slice(1)].join(", ");
  const body = (
    <>
      {pr.state !== undefined && <PrMarkIcon group="state" mark={marks.state} />}
      {label}
      {marks.checks?.kind !== "none" && <PrMarkIcon group="checks" mark={marks.checks} />}
    </>
  );
  const chip =
    "inline-flex shrink-0 items-center gap-1 rounded-sm border border-border px-1 font-mono text-meta leading-5";
  const live = cn(
    chip,
    "text-foreground no-underline outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
  );
  const github = () =>
    openExternalUrl(api, pr.url!).catch((error: unknown) =>
      console.error("feature card: open PR", error),
    );
  const peekPr = (from: Element) =>
    threadId !== undefined &&
    peek({ kind: "pr", threadId, repo: pr.repo, number: pr.number, url: pr.url }, from);
  if (pr.url === undefined) {
    if (threadId === undefined) {
      return (
        <span data-testid="pr-chip" title={title} className={cn(chip, "text-muted-foreground")}>
          {body}
        </span>
      );
    }
    return (
      <button
        type="button"
        data-testid="pr-chip"
        title={title}
        aria-label={name}
        className={live}
        onClick={(event) => peekPr(event.currentTarget)}
      >
        {body}
      </button>
    );
  }
  return (
    <a
      href={pr.url}
      data-testid="pr-chip"
      title={title}
      aria-label={name}
      className={live}
      onClick={(event) => {
        event.preventDefault();
        if (threadId === undefined || throughKey(event)) void github();
        else peekPr(event.currentTarget);
      }}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        void github();
      }}
    >
      {body}
    </a>
  );
}

function StageLine({ card }: { card: FeatureCard }) {
  const at = stationIndex(card.station);
  return (
    <ol
      aria-label={`Stage: ${STATION_LABELS[card.station]}`}
      data-testid="feature-card-stations"
      className="flex items-center gap-1 text-meta"
    >
      {FEATURE_STATIONS.map((station, i) => {
        const count = card.workers.filter((worker) => worker.station === station).length;
        const state = i < at ? "past" : i === at ? "current" : "ahead";
        return (
          <li
            key={station}
            data-station={station}
            data-state={state}
            aria-current={state === "current" ? "step" : undefined}
            className="flex items-center gap-1"
          >
            {i > 0 && (
              <span
                aria-hidden
                className={cn("h-px w-3", i <= at ? "bg-foreground/40" : "bg-border")}
              />
            )}
            <span
              title={state === "current" ? undefined : STATION_LABELS[station]}
              aria-label={state === "current" ? undefined : STATION_LABELS[station]}
              role={state === "current" ? undefined : "img"}
              className={cn(
                "inline-flex items-center gap-0.5",
                state === "current"
                  ? "font-medium text-foreground"
                  : state === "past"
                    ? "text-muted-foreground"
                    : "text-subtle",
              )}
            >
              {state === "current" ? (
                STATION_LABELS[station]
              ) : (
                <span
                  aria-hidden
                  className={cn("size-1.5 rounded-full", i < at ? "bg-foreground/40" : "bg-border")}
                />
              )}
              {count > 1 && <span className="tabular-nums text-muted-foreground">{count}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

const asksYou = (worker: Pick<FeatureCardWorker, "state">) =>
  worker.state === "question" || worker.state === "needsUser";

const workerModelName = (model: string): string =>
  modelDisplayName(
    undefined,
    /^(claude-|opus|sonnet|haiku|fable)/i.test(model) ? "claude" : "codex",
    model,
  );

function WorkerLine({ worker }: { worker: FeatureCardWorker }) {
  const failed = worker.flag === "error";
  const open = useOpenThread();
  const tone = useCardWorkerTone(worker);
  const lostAt = useThreadsStore((s) => {
    const summary = s.byId[worker.threadId];
    const error = summary?.thread.lastError;
    return summary?.status === "error" && error?.machineLost !== undefined
      ? machineLostAt(error)
      : undefined;
  });
  const now = lostAt === undefined ? worker.now : machineLostLine({ at: lostAt }, undefined);
  return (
    <li
      data-testid="feature-card-worker"
      data-station={worker.station}
      data-dot={tone}
      className="flex min-w-0 items-center gap-2 text-meta"
    >
      <StatusDot state={tone} still />
      <span className="flex w-36 min-w-0 shrink-0" title={worker.model}>
        <WorkerLink threadId={worker.threadId}>{worker.title}</WorkerLink>
      </span>
      {worker.model !== undefined && (
        <span
          data-testid="feature-card-model"
          className="max-w-28 shrink-0 truncate text-muted-foreground phone:hidden"
        >
          {workerModelName(worker.model)}
        </span>
      )}
      <Swap
        swapKey={now}
        className={cn(
          "min-w-0 flex-1 truncate",
          failed ? "text-destructive" : "text-muted-foreground",
        )}
      >
        <span data-testid="feature-card-now">{now}</span>
      </Swap>
      {asksYou(worker) && (
        <Button
          size="xs"
          variant="outline"
          data-testid="feature-card-answer"
          className="shrink-0"
          onClick={() => open(worker.threadId)}
        >
          Answer
        </Button>
      )}
      <ThreadMachineMarker threadId={worker.threadId} testId="feature-card-machine" />
      <span className="flex shrink-0 items-center gap-1">
        {worker.prs.map((pr) => (
          <PrChip key={`${pr.repo}#${pr.number}`} pr={pr} threadId={worker.threadId} />
        ))}
      </span>
    </li>
  );
}

const SAVED_DONE: ReadonlySet<FeatureCardWorker["state"]> = new Set([
  "merged",
  "delivered",
  "archived",
]);

const overlapsOf = (card: FeatureCard) => {
  const titles = new Map(card.workers.map((worker) => [worker.threadId, worker]));
  const seen = new Set<string>();
  const out: {
    key: string;
    a: FeatureCardWorker;
    b: FeatureCardWorker;
    files: readonly string[];
  }[] = [];
  for (const worker of card.workers) {
    for (const other of worker.overlapsWith) {
      const key = [worker.threadId, other].toSorted().join(" ");
      const peer = titles.get(other);
      if (seen.has(key) || peer === undefined) continue;
      seen.add(key);
      out.push({ key, a: worker, b: peer, files: worker.overlapFiles });
    }
  }
  return out;
};

const foreignOverlaps = (card: FeatureCard) => {
  const mine = new Set(card.workers.map((worker) => worker.threadId));
  return card.workers.flatMap((worker) =>
    worker.overlapsWith
      .filter((other) => !mine.has(other))
      .map((other) => ({ worker, other, files: worker.overlapFiles })),
  );
};

const filesText = (files: readonly string[]) =>
  files.length === 0
    ? "the same files"
    : files.length === 1
      ? files[0]!
      : `${files[0]!} and ${files.length - 1} more`;

/** A card that hasn't moved for this long shows when it last did; a moving one needs no clock. */
export const FEATURE_CARD_STALE_MS = 30 * 60_000;

/** Whether `card` shows its time: still in play, and quiet for `FEATURE_CARD_STALE_MS` or more. */
export const featureCardStale = (card: FeatureCard, finished: boolean, now: number): boolean =>
  !finished && now - card.updatedAt >= FEATURE_CARD_STALE_MS;

/**
 * One feature, live: its name, when it last moved if that was a while ago, the helper's sentence when there is one for
 * this version, the five-station stage line, a line per worker (name, now line, PR chips) and any
 * advisory overlap between workers. Complete without the helper.
 */
export function FeatureCardView({
  card,
  workerTitle,
}: {
  card: FeatureCard;
  /** Titles of workers outside this card, for overlap with another feature. */
  workerTitle?: (threadId: ThreadId) => string | undefined;
}) {
  if (quietCard(card)) return <MergedFeatureLine card={card} />;
  return <LiveFeatureCard card={card} {...(workerTitle === undefined ? {} : { workerTitle })} />;
}

/**
 * What a worker at the last station did: `merged` when a PR of its merged or the ledger says so,
 * else `delivered` (finished where no PR could be opened, or archived before one merged).
 */
export const workerEndWord = (
  worker: Pick<FeatureCardWorker, "state" | "prs">,
): "merged" | "delivered" =>
  worker.state === "merged" || worker.prs.some((pr) => pr.state === "merged")
    ? "merged"
    : "delivered";

/** A finished feature's word: `merged` when any of its workers merged, else `delivered`. */
export const endWordOf = (card: Pick<FeatureCard, "workers">): "merged" | "delivered" =>
  card.workers.some((worker) => workerEndWord(worker) === "merged") ? "merged" : "delivered";

function FeatureSheetDoor({ card }: { card: Pick<FeatureCard, "workspaceId" | "feature"> }) {
  return (
    <Hint
      label={card.feature}
      render={
        <button
          type="button"
          data-testid="feature-card-open"
          aria-label={`Open feature ${card.feature}`}
          onClick={() => openFeatureSheet(card.workspaceId, card.feature)}
          className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
      }
    >
      <Columns3 aria-hidden className="size-icon-row" />
    </Hint>
  );
}

function MergedFeatureLine({ card }: { card: FeatureCard }) {
  const word = endWordOf(card);
  const solo = card.workers.length === 1 ? card.workers[0] : undefined;
  return (
    <div
      role="group"
      aria-label={`${solo === undefined ? `Feature ${card.feature}` : solo.title}, ${word}`}
      data-testid="feature-card"
      data-flat="true"
      data-feature={card.feature}
      data-version={card.version}
      data-station={card.station}
      className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 py-0.5 text-meta text-muted-foreground"
    >
      {solo === undefined && (
        <button
          type="button"
          data-testid="feature-card-open"
          onClick={() => openFeatureSheet(card.workspaceId, card.feature)}
          className="max-w-full min-w-0 truncate rounded-sm text-left underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {card.feature}
        </button>
      )}
      {card.workers.map((worker) => (
        <span
          key={worker.threadId}
          data-testid="feature-card-worker"
          data-station={worker.station}
          className="flex min-w-0 items-center gap-1.5"
        >
          {solo === undefined && <span aria-hidden>·</span>}
          <WorkerLink threadId={worker.threadId}>{worker.title}</WorkerLink>
          {worker.prs.length > 0 && <span>{workerEndWord(worker)}</span>}
          {worker.prs.map((pr) => (
            <PrChip key={`${pr.repo}#${pr.number}`} pr={pr} threadId={worker.threadId} />
          ))}
        </span>
      ))}
      {card.workers.every((worker) => worker.prs.length === 0) && <span>{word}</span>}
      {solo !== undefined && <FeatureSheetDoor card={card} />}
    </div>
  );
}

function CalmFeatureLine({ card, worker }: { card: FeatureCard; worker: FeatureCardWorker }) {
  return (
    <div
      role="group"
      aria-label={worker.title}
      data-testid="feature-card"
      data-calm="true"
      data-feature={card.feature}
      data-version={card.version}
      data-station={card.station}
      className="flex min-w-0 items-center gap-x-2 py-0.5 text-meta text-muted-foreground"
    >
      <span
        data-testid="feature-card-worker"
        data-station={worker.station}
        data-dot="working"
        className="flex min-w-0 flex-1 items-center gap-2"
      >
        <StatusDot state="working" still />
        <span className="flex min-w-0" title={worker.model}>
          <WorkerLink threadId={worker.threadId}>{worker.title}</WorkerLink>
        </span>
        {worker.model !== undefined && (
          <span data-testid="feature-card-model" className="shrink-0 phone:hidden">
            {workerModelName(worker.model)}
          </span>
        )}
        <Swap swapKey={worker.now} className="min-w-0 shrink-[2] truncate">
          <span data-testid="feature-card-now">{worker.now}</span>
        </Swap>
        <ThreadMachineMarker threadId={worker.threadId} testId="feature-card-machine" />
      </span>
      <FeatureSheetDoor card={card} />
    </div>
  );
}

function LiveFeatureCard({
  card,
  workerTitle,
}: {
  card: FeatureCard;
  workerTitle?: (threadId: ThreadId) => string | undefined;
}) {
  const facts = use(CardFactsContext);
  const calm = calmCard(card, (worker) => cardWorkerTone(worker, facts));
  const summary = useFeatureSummary(card, !calm);
  const overlaps = overlapsOf(card);
  const foreign = foreignOverlaps(card);
  const finished =
    card.held === undefined &&
    (card.station === "merged" || card.workers.every((worker) => worker.state === "archived"));
  const now = useNow(!finished, undefined, 60_000);
  const stale = featureCardStale(card, finished, now);
  if (calm && !stale) return <CalmFeatureLine card={card} worker={card.workers[0]!} />;
  return (
    <article
      aria-label={`Feature ${card.feature}`}
      data-testid="feature-card"
      data-feature={card.feature}
      data-version={card.version}
      data-station={card.station}
      className="my-1 flex w-full max-w-2xl flex-col gap-1.5 rounded-(--radius-md) border border-edge bg-card/40 p-3 text-reading"
    >
      <header className="flex min-w-0 items-center gap-2">
        <PulseOnce
          trigger={card.station}
          tone={card.station === "merged" ? "merged" : "primary"}
          burst={card.station === "merged"}
          className="min-w-0"
        >
          <h3 className="truncate font-medium">
            <button
              type="button"
              data-testid="feature-card-open"
              onClick={() => openFeatureSheet(card.workspaceId, card.feature)}
              className="max-w-full truncate rounded-sm text-left underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              {card.feature}
            </button>
          </h3>
        </PulseOnce>
        {card.group !== undefined && (
          <span className="truncate text-meta text-muted-foreground">{card.group}</span>
        )}
        {card.stage !== undefined && (
          <span
            data-testid="feature-card-stage"
            title={card.stage.note}
            className="max-w-40 truncate rounded-sm bg-muted px-1 text-meta text-muted-foreground"
          >
            {card.stage.current}
          </span>
        )}
        {stale && (
          <span
            data-testid="feature-card-updated"
            title={`Last moved at ${formatStamp(card.updatedAt)}`}
            className="ml-auto shrink-0 text-meta text-muted-foreground tabular-nums"
          >
            {formatStamp(card.updatedAt)}
          </span>
        )}
      </header>
      {summary !== undefined && (
        <p data-testid="feature-card-summary" className="text-meta text-muted-foreground">
          {summary}
        </p>
      )}
      {stageLineShown(card) && <StageLine card={card} />}
      <ul className="flex flex-col gap-0.5">
        {card.workers.map((worker) => (
          <Fragment key={worker.threadId}>
            <WorkerLine worker={worker} />
            {!SAVED_DONE.has(worker.state) && <SavedWorkLine threadId={worker.threadId} />}
          </Fragment>
        ))}
        {card.held?.map((held) => (
          <HeldBriefLine key={held.id} workspaceId={card.workspaceId} held={held} />
        ))}
      </ul>
      {(overlaps.length > 0 || foreign.length > 0) && (
        <ul data-testid="feature-card-overlap" className="flex flex-col gap-0.5 text-meta">
          {overlaps.map(({ key, a, b, files }) => (
            <li key={key} className="flex min-w-0 items-center gap-1 text-muted-foreground">
              <CircleAlert aria-hidden className="size-icon-row shrink-0" />
              <WorkerLink threadId={a.threadId} className="text-foreground">
                {a.title}
              </WorkerLink>
              and
              <WorkerLink threadId={b.threadId} className="text-foreground">
                {b.title}
              </WorkerLink>
              <span className="truncate font-mono">· {filesText(files)}</span>
            </li>
          ))}
          {foreign.map(({ worker, other, files }) => (
            <li
              key={`${worker.threadId} ${other}`}
              className="flex min-w-0 items-center gap-1 text-muted-foreground"
            >
              <CircleAlert aria-hidden className="size-icon-row shrink-0" />
              <WorkerLink threadId={worker.threadId} className="text-foreground">
                {worker.title}
              </WorkerLink>
              and
              <WorkerLink threadId={other} className="text-foreground">
                {workerTitle?.(other) ?? "another worker"}
              </WorkerLink>
              <span className="truncate font-mono">· {filesText(files)}</span>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

const LINE_ICON: Record<StreamLine["kind"], { icon: LucideIcon; className: string }> = {
  merged: { icon: PR_STATE_DISPLAY.merged.icon, className: PR_STATE_DISPLAY.merged.tone },
  delivered: { icon: CircleCheck, className: "text-success" },
  failed: { icon: CircleX, className: "text-destructive" },
  ask: { icon: Hand, className: "text-status-needs" },
  paused: { icon: CirclePause, className: "text-muted-foreground" },
};

/**
 * One event that spoke: "Rate limit merged api#431 14:12". The worker's title names it; the
 * feature's name only stands in where there is no worker to link.
 */
export function StreamLineView({ line, at }: { line: StreamLine; at?: number | undefined }) {
  const tone = LINE_ICON[line.kind];
  return (
    <p
      data-testid="stream-line"
      data-kind={line.kind}
      className="flex min-w-0 items-center gap-1.5 py-0.5 text-meta"
    >
      <tone.icon aria-hidden className={cn("size-icon-row shrink-0", tone.className)} />
      {line.threadId !== undefined ? (
        <WorkerLink threadId={line.threadId}>{line.title ?? (line.feature || "worker")}</WorkerLink>
      ) : (
        line.feature !== "" && <span className="text-muted-foreground">{line.feature}</span>
      )}
      <span className={tone.className}>{line.words}</span>
      {line.pr !== undefined && <PrChip pr={line.pr} threadId={line.threadId} />}
      {at !== undefined && (
        <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">
          {formatStamp(at)}
        </span>
      )}
    </p>
  );
}
