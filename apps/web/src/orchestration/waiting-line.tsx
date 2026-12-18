import {
  AlarmClock,
  Bot,
  CircleArrowUp,
  Cpu,
  Flag,
  Gauge,
  GitBranch,
  HardDrive,
  Hourglass,
  LaptopMinimalCheck,
  Link2,
  MessageCircleQuestion,
  Snail,
  Snowflake,
  Tag,
  Timer,
  Workflow,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { PendingRing, Swap } from "@/motion";

import { waitShort } from "./overview-model";
import { edgeBesidePrs, nowBesidePrs } from "./rail-model";
import type { WaitGlyph, WaitingOn } from "./waiting-on";

const NO_PRS: readonly { readonly number: number }[] = [];

const WAIT_GLYPH: Readonly<Record<WaitGlyph, LucideIcon>> = {
  ci: PendingRing,
  localCheck: LaptopMinimalCheck,
  review: Bot,
  merge: Timer,
  dependency: Link2,
  limit: Gauge,
  run: Workflow,
  timer: AlarmClock,
  triage: MessageCircleQuestion,
  branch: GitBranch,
  thread: Flag,
  ciQueued: Snail,
  load: Cpu,
  disk: HardDrive,
  freeze: Snowflake,
  release: Tag,
  version: CircleArrowUp,
  condition: Hourglass,
};

/**
 * What a worker or an orchestrator at rest waits on, at its row's edge, as calm as an idle row
 * beside the row's hollow dot that already says it waits: the wait's glyph and its key token, the
 * PR or the time ("#397", "08:10"), or its glyph alone for a condition ("a release is published"),
 * where it has them (`WaitEdge`), else its short words without "Waiting" (`waitShort`). Its label
 * and its whole words are its hover; the whole list is on the row's card.
 */
export function WaitingLine({
  waiting,
  testId,
  prs = NO_PRS,
  wrap = false,
}: {
  waiting: WaitingOn;
  testId: string;
  /** PRs its row's chips show, left out of its words. */
  prs?: readonly { readonly number: number }[];
  /**
   * The pane's wide row: its words whole and inline, after its chips in the row's line, which wraps
   * them and cuts them at two lines.
   */
  wrap?: boolean;
}) {
  const edge = wrap ? undefined : edgeBesidePrs(waiting.edge, prs);
  const Glyph = edge === undefined ? undefined : WAIT_GLYPH[edge.glyph];
  const detail = waiting.reasons[0]?.detail;
  return (
    <Swap
      swapKey={waiting.label}
      className={cn("min-w-0 text-meta text-muted-foreground", wrap ? "inline" : "truncate")}
    >
      <span
        data-testid={testId}
        data-kind={waiting.kind}
        data-glyph={edge?.glyph}
        title={detail === undefined ? waiting.label : `${waiting.label}\n${detail}`}
        className={wrap ? "inline" : "flex min-w-0 items-center gap-1"}
      >
        {Glyph !== undefined && <Glyph aria-hidden className="size-icon-chip shrink-0" />}
        <span className={cn(!wrap && "truncate", edge !== undefined && "tabular-nums")}>
          {edge === undefined
            ? nowBesidePrs(wrap ? waiting.label : waitShort(waiting.label), prs)
            : edge.token}
        </span>
      </span>
    </Swap>
  );
}
