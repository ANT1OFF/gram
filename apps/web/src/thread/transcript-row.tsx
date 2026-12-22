import type {
  GramUIMessage,
  SubagentUsageData,
  ThreadId,
  TurnId,
  TurnUndoData,
} from "@gram/contracts";
import { ArrowDown } from "lucide-react";
import { createContext, memo, use, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { StreamExtrasView, useOrchestratorStreamContext } from "@/orchestration/stream-context";
import { digestOf } from "@/orchestration/stream-model";

import { AwaitingToolsProvider } from "./awaiting-tools";
import { FileRefsProvider } from "./file-ref-link";
import { MessageBlock } from "./message-block";
import { PrRefsProvider } from "./pr-ref-link";
import type { MessageFold } from "./tool-group-model";

const TranscriptProvidedContext = createContext(false);

/** Whether an ancestor already mounted `TranscriptProviders` for this transcript. */
export const useTranscriptProvided = () => use(TranscriptProvidedContext);

/** Context providers shared by transcript rows, mountable above `Transcript` to skip delta renders. */
export function TranscriptProviders({
  threadId,
  children,
}: {
  threadId: ThreadId;
  children: ReactNode;
}) {
  return (
    <TranscriptProvidedContext value>
      <PrRefsProvider threadId={threadId}>
        <FileRefsProvider threadId={threadId}>
          <AwaitingToolsProvider threadId={threadId}>{children}</AwaitingToolsProvider>
        </FileRefsProvider>
      </PrRefsProvider>
    </TranscriptProvidedContext>
  );
}

/** Memoized top-of-transcript button for paging older history in without re-rendering on deltas. */
export const EarlierRow = memo(function EarlierRow({
  height,
  loading,
  failed,
  onLoad,
}: {
  height: number;
  loading: boolean;
  failed: boolean;
  onLoad: () => void;
}) {
  return (
    <div
      className="absolute top-0 left-0 flex w-full items-center justify-center"
      style={{ height }}
    >
      <Button
        variant="ghost"
        size="sm"
        pending={loading}
        pendingLabel="Loading earlier messages…"
        onClick={onLoad}
      >
        {failed ? "Couldn't load earlier messages. Try again" : "Show earlier messages"}
      </Button>
    </div>
  );
});

const ARRIVAL_MS = 3000;
const NO_SUBAGENTS: ReadonlyMap<string, readonly GramUIMessage[]> = new Map();
const NO_SUBAGENT_USAGE: ReadonlyMap<string, SubagentUsageData> = new Map();
const NOT_STREAMING: ReadonlySet<string> = new Set();

/** Unread separator drawn above the first message that arrived since the user last looked. */
export function UnreadDivider() {
  return (
    <div
      role="separator"
      aria-label="New since you last looked"
      data-testid="unread-divider"
      className="flex items-center gap-2 pb-2 text-meta font-medium text-link"
    >
      New
      <span aria-hidden className="h-px flex-1 bg-primary/50" />
    </div>
  );
}

/** Memoized transcript row so streaming deltas only re-render the active message's row. */
export const Row = memo(function Row({
  threadId,
  message,
  streamingIds,
  subagents,
  subagentUsage,
  animate,
  turnEnd,
  turnUndo,
  fold,
  foldOpen,
  closing,
  ungrouped,
}: {
  threadId: ThreadId;
  message: GramUIMessage;
  streamingIds: ReadonlySet<string>;
  subagents: ReadonlyMap<string, readonly GramUIMessage[]>;
  subagentUsage: ReadonlyMap<string, SubagentUsageData>;
  animate: boolean;
  turnEnd: TurnId | undefined;
  turnUndo: TurnUndoData | undefined;
  fold: MessageFold | undefined;
  foldOpen: boolean;
  closing: number | undefined;
  ungrouped: boolean;
}) {
  const [arriving] = useState(
    () =>
      animate &&
      message.role === "user" &&
      Date.now() - (message.metadata?.createdAt ?? 0) < ARRIVAL_MS,
  );
  const stream = useOrchestratorStreamContext();
  const streamed = stream !== undefined && digestOf(message) !== undefined;
  return (
    <div className={arriving ? "gram-arrive" : undefined}>
      {!streamed && (
        <MessageBlock
          threadId={threadId}
          message={message}
          streamingIds={streamingIds}
          subagents={subagents}
          subagentUsage={subagentUsage}
          animate={animate}
          turnEnd={turnEnd}
          turnUndo={turnUndo}
          fold={fold}
          foldOpen={foldOpen}
          closing={closing}
          ungrouped={ungrouped}
        />
      )}
      <StreamExtrasView
        messageId={message.id}
        renderReply={(reply) => (
          <MessageBlock
            threadId={threadId}
            message={reply}
            streamingIds={streamingIds.has(reply.id) ? streamingIds : NOT_STREAMING}
            subagents={NO_SUBAGENTS}
            subagentUsage={NO_SUBAGENT_USAGE}
            animate={false}
            turnEnd={undefined}
            turnUndo={undefined}
            fold={undefined}
            foldOpen={false}
          />
        )}
      />
    </div>
  );
});

const PILL =
  "absolute bottom-6 thread-column-center z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-edge bg-popover px-2.5 py-1 text-meta shadow-raised";

/** Shared styling for the bottom Jump to latest / Jump to live pill. */
export const JUMP_PILL = cn(
  PILL,
  "text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
  "phone:right-4 phone:left-auto phone:size-11 phone:translate-x-0 phone:justify-center phone:px-0",
);

/** Label inside the Jump pill that collapses to an arrow icon on narrow phone widths. */
export function JumpLabel({ children }: { children: string }) {
  return (
    <>
      <ArrowDown aria-hidden className="hidden size-icon-bar phone:block" />
      <span className="phone:sr-only">{children}</span>
    </>
  );
}

/** Status/jump pill shown at the bottom of a live worker's transcript. */
export function FollowingLive({
  following,
  streaming,
  pressing,
  onJump,
}: {
  following: boolean;
  streaming: boolean;
  pressing: boolean;
  onJump: () => void;
}) {
  const dot = (
    <span
      aria-hidden
      data-testid="following-live-dot"
      data-streaming={streaming}
      className={cn("size-1.5 rounded-full bg-status-working", streaming && "gram-breathe")}
    />
  );
  return following ? (
    <span role="status" data-testid="following-live" className={cn(PILL, "text-muted-foreground")}>
      {dot}
      Following live
    </span>
  ) : (
    <button
      type="button"
      data-testid="jump-to-live"
      className={cn(JUMP_PILL, pressing && "pointer-events-none")}
      onClick={onJump}
    >
      <span className="contents phone:hidden">{dot}</span>
      <JumpLabel>Jump to live</JumpLabel>
    </button>
  );
}
