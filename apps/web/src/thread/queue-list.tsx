import type { MessageOrigin, QueuedInput, ThreadId, ThreadStatus } from "@gram/contracts";
import { Link } from "@tanstack/react-router";
import {
  ArrowDown,
  ArrowUp,
  ListOrdered,
  MessagesSquare,
  Paperclip,
  Pencil,
  Send,
  X,
} from "lucide-react";
import { useMemo, useRef, useState, type ReactNode } from "react";

import { agentLabel } from "@/agents/agent-display";
import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { Hint } from "@/components/hint";
import { Button } from "@/components/ui/button";
import { useLayoutSync } from "@/lib/effects";
import { cn } from "@/lib/utils";
import { PresenceItem, PresenceList } from "@/motion";
import { queueOps, useThreadsStore } from "@/stores/threads";

import { WAIT_WORDS } from "./awaiting-machine-model";
import { OutgoingLine } from "./outgoing-line";
import { ROLE_ICON } from "./role-chip";
import { useOutgoing } from "./use-outgoing";

const EMPTY: readonly QueuedInput[] = [];

/** What a queued message's Steer button says, enabled. */
export const STEER_LABEL = "Steer now: deliver before the turn ends";

/**
 * What it says while the turn waits on a card: the agent holds the message for the tool call the
 * card is on, so it reads it with the card's answer.
 */
export const STEER_AT_CARD_LABEL = "Steer now: the agent reads it once the card is answered";

/** What the same button says with no turn running, when pressing it sends the message now. */
export const SEND_NOW_LABEL = "Send now: no turn is running";

const NOTHING_RUNNING: ReadonlySet<ThreadStatus> = new Set(["idle", "error", "cold"]);

const AT_CARD: ReadonlySet<ThreadStatus> = new Set(["needsApproval", "needsInput"]);

const queueSendLabel = (status: ThreadStatus | undefined): string =>
  status === undefined
    ? STEER_LABEL
    : NOTHING_RUNNING.has(status)
      ? SEND_NOW_LABEL
      : AT_CARD.has(status)
        ? STEER_AT_CARD_LABEL
        : STEER_LABEL;

/**
 * Why a queued message can't go into the thread now, or `undefined` when it can. A running turn,
 * or one waiting on a card, takes one only from an agent that reads input mid-turn; with no turn
 * running, it is sent.
 */
export const steerBlocked = (
  status: ThreadStatus | undefined,
  steer: boolean | undefined,
  agent: string | undefined,
): string | undefined => {
  if (status !== undefined && NOTHING_RUNNING.has(status)) return undefined;
  if (steer !== true) {
    return `${agent === undefined ? "This agent" : agentLabel(agent)} can't take a message mid-turn, so this one waits for the turn to end`;
  }
  if (status === "running" || (status !== undefined && AT_CARD.has(status))) return undefined;
  return "No turn is running to steer into";
};

/**
 * Why this queued message can't go in past the card the turn waits on, or `undefined`: only the
 * user's own words do, never another thread's or Gram's notice, as the server holds it.
 */
export const pastCardBlocked = (
  status: ThreadStatus | undefined,
  input: QueuedInput["input"],
): string | undefined => {
  if (status === undefined || !AT_CARD.has(status)) return undefined;
  if (input.author === "user" && input.origin === undefined && input.notice === undefined)
    return undefined;
  return "Only your own message goes in past a card: this one waits for the turn to end";
};

function QueueSteer({
  blocked,
  sendLabel,
  onSteer,
}: {
  blocked: string | undefined;
  sendLabel: string;
  onSteer: () => void;
}) {
  return (
    <Hint
      label={blocked ?? sendLabel}
      render={
        <Button
          size="icon-xs"
          variant="ghost"
          data-testid="queue-steer"
          aria-label={blocked === undefined ? sendLabel : `Steer now (${blocked})`}
          disabled={blocked !== undefined}
          focusableWhenDisabled
          className={cn(blocked !== undefined && "opacity-50")}
          onClick={onSteer}
        />
      }
    >
      <Send />
    </Hint>
  );
}

const queuedBecause = (origin: MessageOrigin): string | undefined =>
  origin.mode === "queue"
    ? "queued as context"
    : origin.mode === "steer" || origin.mode === "interrupt"
      ? "queued, as it couldn't be steered"
      : undefined;

function AttachmentCount({ n }: { n: number }) {
  if (n === 0) return null;
  return (
    <span
      aria-label={`${n} attachment${n === 1 ? "" : "s"}`}
      className="ml-1.5 inline-flex items-center gap-0.5 align-middle text-meta text-muted-foreground"
    >
      <Paperclip aria-hidden className="size-icon-row" />
      {n}
    </span>
  );
}

function QueuedFrom({ origin }: { origin: MessageOrigin }) {
  const Icon = origin.role === "orchestrator" ? ROLE_ICON.orchestrator : MessagesSquare;
  const because = queuedBecause(origin);
  return (
    <p
      data-testid="queue-origin"
      className="mb-0.5 flex min-w-0 flex-wrap items-center gap-x-1 text-meta text-muted-foreground"
    >
      <Icon aria-hidden className="size-icon-row shrink-0" />
      <span className="shrink-0">From</span>
      <Link
        to="/t/$threadId"
        params={{ threadId: origin.threadId }}
        className="truncate font-medium text-foreground underline-offset-4 hover:underline"
      >
        {origin.title}
      </Link>
      {because !== undefined && <span className="shrink-0">· {because}</span>}
    </p>
  );
}

const FADE = "1.25rem";

function ScrollFade({
  className,
  children,
  ...data
}: {
  className: string;
  children: ReactNode;
  [data: `data-${string}`]: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ above: false, below: false });
  useLayoutSync(() => {
    const el = box.current;
    if (el === null) return;
    const measure = () => {
      const above = el.scrollTop > 0;
      const below = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      setEdges((was) => (was.above === above && was.below === below ? was : { above, below }));
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    resize?.observe(el);
    if (body.current !== null) resize?.observe(body.current);
    return () => {
      el.removeEventListener("scroll", measure);
      resize?.disconnect();
    };
  }, []);
  const mask =
    edges.above || edges.below
      ? `linear-gradient(to bottom, transparent, #000 ${edges.above ? FADE : "0px"}, #000 calc(100% - ${edges.below ? FADE : "0px"}), transparent)`
      : undefined;
  return (
    <div
      ref={box}
      {...data}
      data-more-above={edges.above || undefined}
      data-more-below={edges.below || undefined}
      className={cn("overflow-y-auto overscroll-contain", className)}
      style={mask === undefined ? undefined : { maskImage: mask }}
    >
      <div ref={body}>{children}</div>
    </div>
  );
}

/**
 * Messages waiting for the current turn to end; editable until they're sent. On a thread that
 * waits for its machine (`Thread.awaitingMachine`) they wait for that instead: the first is drawn
 * in the conversation (`AwaitingMachine`), the rest are listed here under words that say so, and
 * none can be sent now, since there is nothing to send it to.
 */
export function QueueList({ threadId }: { threadId: ThreadId }) {
  const api = useApi();
  const held = useThreadsStore((s) => s.byId[threadId]?.thread.awaitingMachine !== undefined);
  const all = useThreadsStore((s) => s.byId[threadId]?.queue ?? EMPTY);
  const outgoing = useOutgoing(threadId);
  const queue = useMemo(
    () =>
      (held ? all.slice(1) : all).filter(
        ({ input }) =>
          input.clientMessageId === undefined || !outgoing.held.has(input.clientMessageId),
      ),
    [all, held, outgoing.held],
  );
  const firstInConversation = held && all.length === 0;
  const sending = firstInConversation ? outgoing.queue.slice(1) : outgoing.queue;
  const blocked = useThreadsStore((s) => {
    const summary = s.byId[threadId];
    return steerBlocked(summary?.status, summary?.capabilities?.steer, summary?.thread.model.agent);
  });
  const status = useThreadsStore((s) => s.byId[threadId]?.status);
  const sendLabel = queueSendLabel(status);
  const [editing, setEditing] = useState<{ id: string; text: string }>();

  const [failed, setFailed] = useState<{
    threadId: ThreadId;
    status: typeof status;
    text: string;
  }>();

  const getState = useThreadsStore.getState;

  const latest = useRef(0);

  const run = (op: Promise<void>, refused: string) => {
    const press = ++latest.current;
    setFailed(undefined);
    op.catch((error: unknown) => {
      console.error("queue", error);
      if (press === latest.current)
        setFailed({ threadId, status, text: `${refused}: ${errorMessage(error)}` });
    });
  };

  return (
    <PresenceList>
      {failed !== undefined && failed.threadId === threadId && failed.status === status && (
        <PresenceItem key="queue-failed" className="my-2">
          <p role="alert" className="text-meta wrap-anywhere text-destructive">
            {failed.text}
          </p>
        </PresenceItem>
      )}
      {(queue.length > 0 || sending.length > 0) && (
        <PresenceItem key="queue" className="my-2">
          <section
            data-testid="queue"
            data-held={held || undefined}
            aria-label="Queued messages"
            className="space-y-1 text-reading"
          >
            <h3 className="flex items-center gap-1.5 text-meta text-muted-foreground">
              <ListOrdered aria-hidden className="size-icon-row" />
              {held ? WAIT_WORDS.queue : "Queued · sent when the turn ends"}
            </h3>
            <ScrollFade
              data-testid="queue-scroll"
              className="max-h-[min(24rem,32vh,calc(var(--pane-height,100vh)*0.25))]"
            >
              <ol className="space-y-1">
                <PresenceList>
                  {queue.map((item, index) => (
                    <PresenceItem
                      as="li"
                      glide
                      key={item.input.clientMessageId ?? item.id}
                      data-testid="queue-item"
                      className="@container rounded-(--radius-sm) border border-edge bg-card/40 px-2 py-1"
                    >
                      <div className="flex items-start gap-2 @max-xs:flex-col-reverse @max-xs:items-stretch @max-xs:gap-0">
                        {editing?.id === item.id ? (
                          <form
                            className="flex flex-1 flex-col gap-1"
                            onSubmit={(e) => {
                              e.preventDefault();
                              run(
                                queueOps.edit(api, getState, threadId, item.id, {
                                  ...item.input,
                                  text: editing.text,
                                }),
                                "Couldn't save the edit",
                              );
                              setEditing(undefined);
                            }}
                          >
                            <textarea
                              aria-label="Edit queued message"
                              className="max-h-[min(16rem,40vh)] min-h-12 w-full rounded-(--radius-sm) border border-input bg-transparent p-1.5 text-reading outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              value={editing.text}
                              onChange={(e) => setEditing({ id: item.id, text: e.target.value })}
                            />
                            <div className="flex gap-1">
                              <Button type="submit" size="xs">
                                Save
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                onClick={() => setEditing(undefined)}
                              >
                                Cancel
                              </Button>
                            </div>
                          </form>
                        ) : (
                          <>
                            <div className="min-w-0 flex-1">
                              {item.input.origin && <QueuedFrom origin={item.input.origin} />}
                              <ScrollFade
                                data-testid="queue-text"
                                className="max-h-[min(8rem,20vh,calc(var(--pane-height,100vh)*0.2))] whitespace-pre-wrap wrap-anywhere"
                              >
                                {item.input.text}
                                <AttachmentCount n={item.input.attachments?.length ?? 0} />
                              </ScrollFade>
                            </div>
                            <div className="flex shrink-0 flex-wrap items-center justify-end">
                              {!held && (
                                <QueueSteer
                                  blocked={blocked ?? pastCardBlocked(status, item.input)}
                                  sendLabel={sendLabel}
                                  onSteer={() =>
                                    run(
                                      queueOps.steer(api, getState, threadId, item.id),
                                      NOTHING_RUNNING.has(status ?? "running")
                                        ? "Couldn't send"
                                        : "Couldn't steer",
                                    )
                                  }
                                />
                              )}
                              <Hint
                                label="Move up"
                                render={
                                  <Button
                                    size="icon-xs"
                                    variant="ghost"
                                    aria-label="Move up"
                                    disabled={index === 0}
                                    onClick={() =>
                                      run(
                                        queueOps.move(api, getState, threadId, item.id, -1),
                                        "Couldn't move it",
                                      )
                                    }
                                  />
                                }
                              >
                                <ArrowUp />
                              </Hint>
                              <Hint
                                label="Move down"
                                render={
                                  <Button
                                    size="icon-xs"
                                    variant="ghost"
                                    aria-label="Move down"
                                    disabled={index === queue.length - 1}
                                    onClick={() =>
                                      run(
                                        queueOps.move(api, getState, threadId, item.id, 1),
                                        "Couldn't move it",
                                      )
                                    }
                                  />
                                }
                              >
                                <ArrowDown />
                              </Hint>
                              <Hint
                                label="Edit"
                                render={
                                  <Button
                                    size="icon-xs"
                                    variant="ghost"
                                    aria-label="Edit"
                                    onClick={() =>
                                      setEditing({ id: item.id, text: item.input.text })
                                    }
                                  />
                                }
                              >
                                <Pencil />
                              </Hint>
                              <Hint
                                label="Remove"
                                render={
                                  <Button
                                    size="icon-xs"
                                    variant="ghost"
                                    aria-label="Remove"
                                    onClick={() =>
                                      run(
                                        queueOps.remove(api, getState, threadId, item.id),
                                        "Couldn't remove it",
                                      )
                                    }
                                  />
                                }
                              >
                                <X />
                              </Hint>
                            </div>
                          </>
                        )}
                      </div>
                    </PresenceItem>
                  ))}
                  {sending.map(({ id, arrivesAs, input }) => (
                    <PresenceItem
                      as="li"
                      glide
                      key={arrivesAs ?? id}
                      data-testid="queue-item"
                      data-outgoing="true"
                      className="@container rounded-(--radius-sm) border border-edge bg-card/40 px-2 py-1"
                    >
                      <div className="flex items-start gap-2 @max-xs:flex-col-reverse @max-xs:items-stretch @max-xs:gap-0">
                        <div className="min-w-0 flex-1">
                          <ScrollFade
                            data-testid="queue-text"
                            className="max-h-[min(8rem,20vh,calc(var(--pane-height,100vh)*0.2))] whitespace-pre-wrap wrap-anywhere"
                          >
                            {input.text}
                            <AttachmentCount n={input.attachments?.length ?? 0} />
                          </ScrollFade>
                        </div>
                        <OutgoingLine
                          id={id}
                          className="min-h-7 max-w-[60%] shrink-0 justify-end @max-xs:max-w-full"
                        />
                      </div>
                    </PresenceItem>
                  ))}
                </PresenceList>
              </ol>
            </ScrollFade>
          </section>
        </PresenceItem>
      )}
    </PresenceList>
  );
}
