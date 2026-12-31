import {
  effectiveCheckout,
  isAppNote,
  isReplyReminder,
  type SubagentUsageData,
  type GramUIMessage,
  type ThreadId,
  type TurnId,
  type TurnUndoData,
} from "@gram/contracts";
import { FileText, Paperclip } from "lucide-react";
import { memo, useMemo, useState } from "react";

import {
  Message,
  MessageContent,
  MessageResponse,
  type MessageResponseProps,
} from "@/components/ai-elements/message";
import { DocCard } from "@/docs/doc-card";
import { boardRequestOf } from "@/orchestration/board-model";
import { StreamExtrasView, useOrchestratorStreamContext } from "@/orchestration/stream-context";
import { checkoutRelative } from "@/panels/files/files-store";
import { formatMessageTime } from "@/lib/time";
import { imageDataUrl, useAttachmentImage } from "@/panels/files/image-preview";
import { copyText } from "@/settings/copy-text";
import { useLayoutStore } from "@/stores/layout";
import { outgoingIdOf } from "@/stores/outgoing";
import { useThreadsStore } from "@/stores/threads";
import { useTurnFolds } from "@/stores/turn-folds";

import { AnsweredQuestions, answeredQuestionsOf } from "./answered-question";
import { AgentErrorCard } from "./agent-error-card";
import { BoardRequestBubble } from "./board-request-bubble";
import { BabysitReportCard } from "./babysit-report-card";
import { NumberGoalRow } from "./number-goal-row";
import { CompactionMarker, IdleCompactRequest } from "./compaction-marker";
import { SessionRestartMarker } from "./session-restart-marker";
import { AttachmentLightbox } from "./attachment-lightbox";
import { MockCard } from "./mock-visuals";
import {
  ConversationLine,
  DeliveryLine,
  MessageActions,
  messageText,
  OutgoingActions,
} from "./message-actions";
import { FILE_REF_COMPONENTS } from "./file-ref-link";
import { rehypeFileRefs } from "./file-refs";
import { PR_REF_COMPONENTS } from "./pr-ref-link";
import { rehypePrRefs } from "./pr-refs";
import { ReasoningBlock } from "./reasoning-block";
import { ThreadMessage } from "./message-origin";
import { THREAD_REF_COMPONENTS, ThreadLinkedText } from "./thread-ref-link";
import { rehypeWorkerNames, WORKER_REF_COMPONENTS } from "./worker-names";
import { rehypeThreadRefs } from "./thread-refs";
import {
  DreamReportCard,
  HandoffDivider,
  MemoryWriteCard,
  WorkerAnswerCard,
  OrchestrationDigestCard,
  WorkerReportCard,
} from "./orchestration-cards";
import { WorkerQuestionCard } from "./worker-question-card";
import { isNotice, leavesOut, showsInConversation } from "./conversation-only";
import { isToolPart } from "./parts";
import { retriedCalls, RetriedCallsContext } from "./retried-calls";
import { shownMessageOf } from "./shown-message";
import { showsInSimple, showsRowInSimple, simpleMarkdown } from "./simple-view";
import { useTranscriptView } from "./transcript-view";
import { HumanReviewNoticeCard, ReviewNoticeCard } from "./review-notice-card";
import { TaskChip } from "./task-chip";
import { WaitChip, WaitNoteLine } from "./waiting-tray";
import { ArtifactCard } from "./artifact-card";
import { PreviewFileCard } from "./preview-file-card";
import { previewableFiles } from "./preview-files";
import { publishedArtifacts } from "./published-artifacts";
import { HostToolCard, ToolCard, useHasHostCard } from "./tool-cards";
import { startsSubagent } from "./subagent-calls";
import { SubagentGroup, ToolGroup, TurnFoldRow } from "./tool-group";
import { TurnTimelineButton } from "./turn-timeline";
import { runCalls, toolImagesOf, toolRuns, type MessageFold } from "./tool-group-model";
import { OutputSourceContext } from "./deferred-output";
import { ToolImages, ToolImagesContext } from "./tool-images";
import { TurnFilesChip } from "./turn-files-chip";
import { isUndoReceipt, TurnUndoMarker } from "./turn-undo-marker";
import { WidgetCard } from "./widget-card";

/**
 * A `file://` part URL as the path it names. A Windows URL is `file:///C:/…`, whose path is `C:/…`:
 * keeping the slash names a file that doesn't exist, so the server refused every preview there.
 */
export const filePath = (url: string) => {
  if (!url.startsWith("file://")) return url;
  const path = decodeURIComponent(url.slice("file://".length));
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
};

type RehypePlugins = Extract<MessageResponseProps["rehypePlugins"], (...args: never) => unknown>;

const refRehypePlugins: RehypePlugins = (defaults) => [
  defaults["raw"]!,
  defaults["sanitize"]!,
  rehypeThreadRefs,
  rehypeFileRefs,
  defaults["harden"]!,
  rehypePrRefs,
];
const REF_COMPONENTS = {
  ...PR_REF_COMPONENTS,
  ...FILE_REF_COMPONENTS,
  ...THREAD_REF_COMPONENTS,
  ...WORKER_REF_COMPONENTS,
};

function useRefPlugins(): RehypePlugins {
  const workers = useOrchestratorStreamContext()?.workers;
  return useMemo(
    () =>
      workers === undefined || workers.length === 0
        ? refRehypePlugins
        : (defaults) => [...refRehypePlugins(defaults), rehypeWorkerNames(workers)],
    [workers],
  );
}

const PREVIEWABLE = /\.(?:png|jpe?g|gif|webp|svg)$/i;

function MessageAttachment({
  threadId,
  url,
  filename,
}: {
  threadId: ThreadId;
  url: string;
  filename: string | undefined;
}) {
  const path = filePath(url);
  const name = filename ?? path;
  const query = useAttachmentImage(threadId, path, PREVIEWABLE.test(path));
  const src = imageDataUrl(query.data);
  return (
    <li data-testid="message-attachment" title={path} className="max-w-full">
      {src === undefined ? (
        <span className="flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-meta">
          <Paperclip aria-hidden className="size-icon-row" />
          {name}
        </span>
      ) : (
        <AttachmentLightbox src={src} name={name} />
      )}
    </li>
  );
}

function SentFile({ threadId, url }: { threadId: ThreadId; url: string }) {
  const path = filePath(url);
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  const query = useAttachmentImage(threadId, path, PREVIEWABLE.test(path));
  const src = imageDataUrl(query.data);
  const requestPanel = useLayoutStore((s) => s.requestPanel);
  const thread = useThreadsStore((s) => s.byId[threadId]?.thread);
  const root = thread === undefined ? undefined : effectiveCheckout(thread).path;
  const inCheckout = checkoutRelative(path, root) !== undefined;
  const [copied, setCopied] = useState(false);
  const card =
    "flex max-w-full items-center gap-2 self-start rounded-md border border-border px-2 py-1.5 text-left text-reading hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
  return (
    <div data-testid="sent-file" title={path} className="my-1 flex max-w-full flex-col gap-1">
      {src !== undefined ? (
        <>
          <AttachmentLightbox src={src} name={name} />
          <span className="truncate text-meta text-muted-foreground">{name}</span>
        </>
      ) : inCheckout ? (
        <button
          type="button"
          aria-label={`Open ${name} in Files`}
          className={card}
          onClick={() => requestPanel({ threadId, panel: "files", target: path }, threadId)}
        >
          <FileText aria-hidden className="size-icon-row shrink-0 text-muted-foreground" />
          <span className="truncate">{name}</span>
        </button>
      ) : (
        <button
          type="button"
          aria-label={`Copy the path of ${name}`}
          className={card}
          onClick={() => {
            copyText(path).then(
              () => setCopied(true),
              (error: unknown) => console.error("sent file: copy path", error),
            );
          }}
        >
          <FileText aria-hidden className="size-icon-row shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{name}</span>
            <span
              key={copied ? "copied" : "path"}
              className={`truncate text-meta text-muted-foreground${copied ? " gram-fade" : ""}`}
            >
              {copied ? "Path copied" : path}
            </span>
          </span>
        </button>
      )}
    </div>
  );
}

export interface MessageBlockProps {
  threadId: ThreadId;
  message: GramUIMessage;
  streamingIds: ReadonlySet<string>;
  subagents: ReadonlyMap<string, readonly GramUIMessage[]>;
  /** The latest counts for each subagent run, keyed by its tool call id. */
  subagentUsage: ReadonlyMap<string, SubagentUsageData>;
  /** Animates streaming text; background panes still render chunks, just without animation. */
  animate?: boolean;
  /** Set on a finished turn's last reply: the turn whose changed files it offers. */
  turnEnd?: TurnId | undefined;
  /** The receipt for undoing `turnEnd`'s file edits, once they were. */
  turnUndo?: TurnUndoData | undefined;
  /** How this reply's turn folds, when it does. */
  fold?: MessageFold | undefined;
  /** The reader opened that fold. */
  foldOpen?: boolean | undefined;
  /** In the simple view: the first part of the closing words this reply answers in, if it does. */
  closing?: number | undefined;
  /** Its calls stay as they were while it streamed, each its own row (`keepRows`). */
  ungrouped?: boolean | undefined;
  workerCards?: ReadonlyMap<number, string> | undefined;
}

export const MessageBlock = memo(function MessageBlock({
  threadId,
  message,
  streamingIds,
  subagents,
  subagentUsage,
  animate = false,
  turnEnd,
  turnUndo,
  fold,
  foldOpen = false,
  closing,
  ungrouped = false,
  workerCards,
}: MessageBlockProps) {
  const topLevel = message.metadata?.parentToolUseId === undefined;
  const refPlugins = useRefPlugins();
  const hasCard = useHasHostCard();
  const toolImages = useMemo(
    () => ({ threadId, byCall: toolImagesOf(message.parts) }),
    [threadId, message.parts],
  );
  const retried = useMemo(() => retriedCalls(message.parts), [message.parts]);
  const outputSource = useMemo(() => ({ threadId, messageId: message.id }), [threadId, message.id]);
  const createdAt = message.metadata?.createdAt;
  const sentAt = createdAt === undefined ? undefined : formatMessageTime(createdAt);
  const floating = useOrchestratorStreamContext() !== undefined && topLevel;
  const { conversationOnly, simple } = useTranscriptView();

  if (message.role === "user") {
    if (
      simple
        ? !showsRowInSimple(message, undefined, hasCard)
        : conversationOnly && isNotice(message)
    )
      return null;
    if (isReplyReminder(message)) return <ReplyReminderLine />;
    if (isAppNote(message)) return <AppNoteLine text={messageText(message)} />;
    const notice = message.parts.find((p) => p.type === "data-review-notice");
    const humanReview = message.parts.find((p) => p.type === "data-human-review-notice");
    const digest = message.parts.find((p) => p.type === "data-orchestration-digest");
    const idleCompact = message.parts.find((p) => p.type === "data-idle-compact");
    if (idleCompact) return <IdleCompactRequest notice={idleCompact.data} />;
    const origin = message.parts.find((p) => p.type === "data-thread-origin");
    const waitNote = conversationOnly
      ? undefined
      : message.parts.find((p) => p.type === "data-wait-note");
    const waitChips = conversationOnly
      ? []
      : message.parts.flatMap((p) => (p.type === "data-wait" ? [p] : []));
    const files = message.parts.flatMap((part) => (part.type === "file" ? [part] : []));
    const attached = files.length > 0 && (
      <ul aria-label="Attached files" className="mt-1 flex flex-wrap gap-1 whitespace-normal">
        {files.map((file, i) => (
          <MessageAttachment
            key={`${file.url}:${i}`}
            threadId={threadId}
            url={file.url}
            filename={file.filename}
          />
        ))}
      </ul>
    );
    if (origin && !notice && !humanReview && !digest) {
      return (
        <Message from="assistant" data-testid="message-from-thread">
          <div
            data-testid="message-time"
            title={topLevel ? undefined : sentAt}
            className="contents"
          >
            <ThreadMessage origin={origin.data} messageId={message.id} text={messageText(message)}>
              <ThreadLinkedText text={messageText(message)} />
              {attached}
            </ThreadMessage>
          </div>
          {waitChips.map((part) => (
            <WaitChip key={part.id} wait={part.data} />
          ))}
          {waitNote && <WaitNoteLine note={waitNote.data} />}
          {message.metadata?.unconfirmed === true && <DeliveryLine message={message} start />}
          {topLevel && <MessageActions threadId={threadId} message={message} />}
        </Message>
      );
    }
    const onItsWay = outgoingIdOf(message);
    const besideBubble = floating && !notice && !humanReview && !digest;
    const boardRequest =
      notice || humanReview || digest ? undefined : boardRequestOf(messageText(message));
    const bubble = (
      <div
        data-testid="message-time"
        title={topLevel ? undefined : sentAt}
        className={
          besideBubble ? "relative ml-auto flex w-fit max-w-full flex-col gap-2" : "contents"
        }
      >
        {notice ? (
          <ReviewNoticeCard notice={notice.data} text={messageText(message)} />
        ) : humanReview ? (
          <HumanReviewNoticeCard notice={humanReview.data} text={messageText(message)} />
        ) : digest ? (
          <OrchestrationDigestCard
            digest={digest.data}
            text={messageText(message)}
            createdAt={message.metadata?.createdAt}
          />
        ) : boardRequest ? (
          <BoardRequestBubble request={boardRequest} text={messageText(message)}>
            {attached}
          </BoardRequestBubble>
        ) : (
          <MessageContent className="whitespace-pre-wrap">
            {messageText(message)}
            {attached}
          </MessageContent>
        )}
        {besideBubble &&
          (onItsWay === undefined ? (
            <MessageActions threadId={threadId} message={message} floating />
          ) : (
            <OutgoingActions id={onItsWay} floating />
          ))}
      </div>
    );
    return (
      <Message
        from="user"
        data-testid="message-user"
        className={besideBubble ? "@container/message" : undefined}
      >
        {besideBubble ? <div className="flex flex-col float-actions:pl-48">{bubble}</div> : bubble}
        {waitChips.map((part) => (
          <WaitChip key={part.id} wait={part.data} />
        ))}
        {waitNote && <WaitNoteLine note={waitNote.data} />}
        <ConversationLine message={message} />
        <DeliveryLine message={message} />
        {topLevel &&
          !besideBubble &&
          (onItsWay === undefined ? (
            <MessageActions threadId={threadId} message={message} />
          ) : (
            <OutgoingActions id={onItsWay} />
          ))}
      </Message>
    );
  }

  if (
    simple
      ? !showsRowInSimple(message, closing, hasCard)
      : conversationOnly && !showsInConversation(message)
  )
    return null;
  const streaming = streamingIds.has(message.id);
  const folded = fold !== undefined && !foldOpen;
  const actions = topLevel && !streaming && !(folded && fold.empty) && !isUndoReceipt(message);
  const renderSubagent = (child: GramUIMessage) => (
    <MessageBlock
      threadId={threadId}
      message={child}
      streamingIds={streamingIds}
      subagents={subagents}
      subagentUsage={subagentUsage}
      animate={animate}
    />
  );

  const apart = folded ? fold.apart : undefined;
  const runs = toolRuns(
    message.parts,
    workerCards ? new Set([...(apart ?? []), ...workerCards.keys()]) : apart,
    hasCard,
    streaming || ungrouped,
  );
  const reasoningIndex = message.parts.findLastIndex((part) => part.type === "reasoning");
  const reasoningOpen =
    streaming &&
    message.parts.some((part) => part.type === "reasoning" && part.state === "streaming");
  return (
    <Message
      from="assistant"
      data-testid="message-assistant"
      data-streaming={streaming ? "true" : undefined}
      className={floating ? "@container/message relative max-w-full" : "max-w-full"}
    >
      {fold?.row && (
        <div className="flex max-w-full items-center gap-0.5 self-start">
          <TurnFoldRow
            turn={fold.row}
            open={foldOpen}
            onToggle={() => useTurnFolds.getState().choose(threadId, fold.turn, !foldOpen)}
          />
          {fold.row.tools > 0 && (
            <TurnTimelineButton threadId={threadId} turn={fold.turn} summary={fold.row} />
          )}
        </div>
      )}
      <MessageContent
        data-testid="message-time"
        title={actions ? undefined : sentAt}
        className="w-full gap-3 overflow-clip [overflow-clip-margin:1rem]"
      >
        <OutputSourceContext value={outputSource}>
          <ToolImagesContext value={toolImages}>
            <RetriedCallsContext value={retried}>
              {message.parts.map((part, i) => {
                const key = `${message.id}:${i}`;
                if (simple && !showsInSimple(part, i, closing, hasCard)) return null;
                const sent = topLevel ? shownMessageOf(part) : undefined;
                if (sent !== undefined) {
                  return (
                    <div key={key} data-testid="sent-message" className="contents">
                      <MessageResponse
                        isAnimating={animate && streaming && sent.state === "sending"}
                        components={REF_COMPONENTS}
                        rehypePlugins={refPlugins}
                      >
                        {sent.text}
                      </MessageResponse>
                    </div>
                  );
                }
                if (simple && isToolPart(part)) {
                  const questions = answeredQuestionsOf(part);
                  return questions.length > 0 ? (
                    <AnsweredQuestions key={key} questions={questions} />
                  ) : (
                    <HostToolCard key={key} part={part} />
                  );
                }
                if (conversationOnly && leavesOut(part)) {
                  return isToolPart(part) ? (
                    <ToolImages
                      key={key}
                      part={part}
                      size="thumbnail"
                      className="flex flex-wrap items-end gap-2"
                    />
                  ) : null;
                }
                if (runs.absorbed.has(i) || fold?.under.has(i)) return null;
                const card = workerCards?.get(i);
                const worker =
                  card === undefined ? null : (
                    <StreamExtrasView key={`${key}:worker`} messageId={message.id} cards={[card]} />
                  );
                if (folded && fold.hidden.has(i)) return worker;
                const run = runs.starts.get(i);
                if (run) {
                  const calls = runCalls(run);
                  if (calls[0] && startsSubagent(calls[0])) {
                    return (
                      <SubagentGroup
                        key={key}
                        calls={calls}
                        subagents={subagents}
                        subagentUsage={subagentUsage}
                        streamingIds={streamingIds}
                        renderSubagent={renderSubagent}
                      />
                    );
                  }
                  return (
                    <ToolGroup
                      key={key}
                      run={run}
                      subagents={subagents}
                      subagentUsage={subagentUsage}
                      streamingIds={streamingIds}
                      renderSubagent={renderSubagent}
                    />
                  );
                }
                if (isToolPart(part)) {
                  const tool = (
                    <ToolCard
                      key={key}
                      part={part}
                      subagents={subagents}
                      subagentUsage={subagentUsage}
                      streamingIds={streamingIds}
                      renderSubagent={renderSubagent}
                    />
                  );
                  return worker === null ? tool : [tool, worker];
                }
                switch (part.type) {
                  case "text":
                    return (
                      <MessageResponse
                        key={key}
                        isAnimating={animate && streaming}
                        components={REF_COMPONENTS}
                        rehypePlugins={refPlugins}
                      >
                        {part.text}
                      </MessageResponse>
                    );
                  case "reasoning":
                    return i === reasoningIndex ? (
                      <ReasoningBlock key={key} isStreaming={reasoningOpen} />
                    ) : null;
                  case "file":
                    return <SentFile key={key} threadId={threadId} url={part.url} />;
                  case "data-chapter":
                    return (
                      <div
                        key={key}
                        id={`chapter-${part.data.id}`}
                        data-testid="chapter"
                        className="my-3 flex items-center gap-3 text-meta font-medium text-muted-foreground"
                      >
                        <span className="h-px flex-1 bg-border" />
                        {part.data.title}
                        <span className="h-px flex-1 bg-border" />
                      </div>
                    );
                  case "data-compaction":
                    return <CompactionMarker key={key} compaction={part.data} />;
                  case "data-session-restart":
                    return <SessionRestartMarker key={key} restart={part.data} />;
                  case "data-turn-undo":
                    return <TurnUndoMarker key={key} undo={part.data} />;
                  case "data-agent-error":
                    return <AgentErrorCard key={key} threadId={threadId} error={part.data} />;
                  case "data-task-chip":
                    return <TaskChip key={key} threadId={threadId} chip={part.data} />;
                  case "data-wait":
                    return <WaitChip key={key} wait={part.data} />;
                  case "data-widget":
                    return <WidgetCard key={key} widget={part.data} />;
                  case "data-number-goal":
                    return <NumberGoalRow key={key} goal={part.data} />;
                  case "data-babysit-report":
                    return <BabysitReportCard key={key} report={part.data} />;
                  case "data-worker-report":
                    return <WorkerReportCard key={key} report={part.data} />;
                  case "data-memory-write":
                    return <MemoryWriteCard key={key} write={part.data} />;
                  case "data-handoff":
                    return <HandoffDivider key={key} handoff={part.data} />;
                  case "data-worker-answer":
                    return <WorkerAnswerCard key={key} answer={part.data} threadId={threadId} />;
                  case "data-worker-question":
                    return (
                      <WorkerQuestionCard key={key} question={part.data} threadId={threadId} />
                    );
                  case "data-mock":
                    return <MockCard key={key} threadId={threadId} mock={part.data} />;
                  case "data-doc":
                    return <DocCard key={key} card={part.data} />;
                  case "data-dream-report":
                    return <DreamReportCard key={key} report={part.data} threadId={threadId} />;
                  default:
                    return null;
                }
              })}
            </RetriedCallsContext>
          </ToolImagesContext>
        </OutputSourceContext>
        <PublishedFileCards threadId={threadId} parts={message.parts} artifactsOnly={simple} />
      </MessageContent>
      {actions && turnEnd !== undefined && !conversationOnly && (
        <TurnFilesChip threadId={threadId} turnId={turnEnd} undo={turnUndo} />
      )}
      {actions && (
        <MessageActions
          threadId={threadId}
          message={message}
          turnEnd={turnEnd !== undefined}
          floating={floating}
          {...(simple ? { plain: simpleMarkdown(message, closing) } : {})}
        />
      )}
      {fold !== undefined &&
        [...fold.under].map((i) => {
          const part = message.parts[i];
          return part?.type === "data-task-chip" ? (
            <TaskChip key={part.data.id} threadId={threadId} chip={part.data} />
          ) : null;
        })}
    </Message>
  );
});

function ReplyReminderLine() {
  return (
    <p data-testid="reply-reminder" className="my-1 text-meta text-muted-foreground">
      The agent stopped without a message to you, so it was reminded to send one.
    </p>
  );
}

function AppNoteLine({ text }: { text: string }) {
  return (
    <details data-testid="app-note" className="my-1 text-meta text-muted-foreground">
      <summary className="w-fit cursor-pointer rounded-2xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        The agent was told what changed
      </summary>
      <p className="mt-1 wrap-anywhere whitespace-pre-wrap">{text}</p>
    </details>
  );
}

function PublishedFileCards({
  threadId,
  parts,
  artifactsOnly,
}: {
  threadId: ThreadId;
  parts: readonly unknown[];
  artifactsOnly: boolean;
}) {
  const artifacts = publishedArtifacts(parts);
  const sources = new Set(artifacts.flatMap((artifact) => artifact.source?.path ?? []));
  return (
    <>
      {artifacts.map((artifact) => (
        <ArtifactCard key={artifact.url} threadId={threadId} artifact={artifact} />
      ))}
      {(artifactsOnly ? [] : previewableFiles(parts))
        .filter((file) => !sources.has(file.path))
        .map((file) => (
          <PreviewFileCard key={file.path} threadId={threadId} file={file} />
        ))}
    </>
  );
}
