import type { SideChatLook, SideChatMessage, ThreadId } from "@gram/contracts";
import { sendKeyOf, SIDE_CHAT_TEXT_MAX } from "@gram/contracts";
import { useMutation } from "@tanstack/react-query";
import { ArrowDown, MessageCircleMore, X } from "lucide-react";
import { useRef, useState, type RefObject } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { MessageResponse } from "@/components/ai-elements/message";
import { EmptyState } from "@/components/empty-state";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { enterSends } from "@/composer/send-key";
import type { ThreadSideChatProps, ThreadSideQuestion } from "@/embed/contract";
import { useExternalSync, useLatest, useLayoutSync, useSubscription } from "@/lib/effects";
import { useFollowBottom } from "@/lib/use-follow-bottom";
import { usePhone } from "@/lib/use-phone";
import { Shimmer } from "@/motion";
import { PanelMessage } from "@/panels/panel-message";
import { useServerSettings } from "@/settings-sync/store";
import { useLayoutStore } from "@/stores/layout";
import { quoteLabel, useTextNotesStore } from "@/stores/text-notes";
import { CopyButton } from "@/thread/copy-command";

import { quotedAnswer } from "./quoted-answer";
import {
  useSideChatDraft,
  useSideChatStore,
  type SideChatDraft,
  type SideChatView,
} from "./side-chat-store";

/** What a page that shows the panel without the app does for it. */
export type SideChatPage = Omit<ThreadSideChatProps, "threadId" | "server">;

/**
 * Questions beside a thread, answered while its agent works by a session that can only read. The
 * agent sees none of it until an answer is added to the thread.
 */
export function SideChatPanel({
  threadId,
  page,
}: {
  threadId: ThreadId;
  page?: SideChatPage | undefined;
}) {
  const api = useApi();
  const view = useSideChatStore((s) => s.views[threadId]);
  const [failed, setFailed] = useState<string>();
  const [current, setCurrent] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useSubscription(() => {
    const ended = new AbortController();
    const { heard } = useSideChatStore.getState();
    const follow = async () => {
      for await (const event of api.sideChatFeed(threadId, ended.signal)) {
        heard(threadId, event);
        setCurrent(true);
      }
    };
    follow().catch((error: unknown) => {
      if (!ended.signal.aborted) setFailed(errorMessage(error));
    });
    return () => ended.abort();
    // oxlint-disable-next-line react/exhaustive-deps -- another attempt follows it again
  }, [api, threadId, attempt]);

  if (failed !== undefined && (view === undefined || page !== undefined))
    return (
      <div className="flex flex-col items-center">
        <PanelMessage>{failed}</PanelMessage>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => {
            setFailed(undefined);
            setAttempt((was) => was + 1);
          }}
        >
          Retry
        </Button>
      </div>
    );
  if (view === undefined)
    return (
      <>
        <PanelMessage loading>Opening the side chat…</PanelMessage>
        {page?.meanwhile}
      </>
    );
  return <Conversation threadId={threadId} view={view} current={current} page={page} />;
}

interface Asked extends SideChatDraft {
  readonly id?: string;
}

const sentIds = new Set<string>();

const useAsking = (threadId: ThreadId, page: SideChatPage | undefined) => {
  const api = useApi();
  const own = useSideChatDraft(threadId);
  const keep = useSideChatStore((s) => s.setDraft);
  const draft = page?.draft ?? own;
  const setDraft = page?.onDraft ?? ((next: SideChatDraft) => keep(threadId, next));
  const latest = useLatest({ draft, setDraft });
  const ask = useMutation({
    mutationFn: ({ text, about }: Asked) => api.askSideChat(threadId, { text, about }),
    onError: (_, { text, about }) => {
      const { draft: was, setDraft: put } = latest.current;
      put({
        text: was.text.trim() === "" ? text : `${text}\n\n${was.text}`,
        about: was.about ?? about,
      });
    },
  });
  return { draft, setDraft, ask };
};
type Asking = ReturnType<typeof useAsking>;

const useHeldQuestion = (
  held: ThreadSideQuestion | undefined,
  onAsked: SideChatPage["onAsked"],
  { ask }: Asking,
  view: SideChatView,
  current: boolean,
) => {
  const askedIn = useRef<SideChatView>(undefined);
  const { isPending, mutate } = ask;
  useExternalSync(() => {
    const free = view.status === "idle" && view.unavailable === undefined && !isPending;
    if (held === undefined || !current || !free || view === askedIn.current) return;
    if (sentIds.has(held.id)) return;
    sentIds.add(held.id);
    askedIn.current = view;
    mutate(held, { onError: () => (askedIn.current = undefined) });
    onAsked?.(held.id);
  }, [held, onAsked, isPending, mutate, view, current]);
};

function Conversation({
  threadId,
  view,
  current,
  page,
}: {
  threadId: ThreadId;
  view: SideChatView;
  current: boolean;
  page: SideChatPage | undefined;
}) {
  const asking = useAsking(threadId, page);
  const { ask } = asking;
  const field = useRef<HTMLTextAreaElement>(null);
  const held = page?.waiting?.[0];
  useHeldQuestion(held, page?.onAsked, asking, view, current);
  const idle = view.status === "idle";
  const onItsWay = idle && ask.isPending ? ask.variables : undefined;
  const sent = ask.variables?.id;
  const waiting = page?.waiting?.filter(({ id }) => id !== sent) ?? [];
  const nothing = view.messages.length === 0 && onItsWay === undefined && waiting.length === 0;
  const takeBack = page?.onTakeBack;
  if (view.unavailable !== undefined && nothing)
    return <PanelMessage icon={MessageCircleMore}>{view.unavailable}</PanelMessage>;
  return (
    <div data-testid="side-chat" className="flex min-h-0 flex-1 flex-col">
      <Announced view={view} />
      {nothing ? (
        <EmptyState
          icon={MessageCircleMore}
          title="Ask about this thread"
          line="The agent keeps working."
          className="flex-1 justify-center"
        />
      ) : (
        <Messages
          threadId={threadId}
          view={view}
          onAdd={page?.onAdd}
          onItsWay={onItsWay}
          waiting={waiting}
          onTakeBack={
            takeBack &&
            ((question) => {
              takeBack(question);
              field.current?.focus();
            })
          }
        />
      )}
      {view.unavailable === undefined ? (
        <Ask
          threadId={threadId}
          view={view}
          asking={asking}
          field={field}
          inPage={page !== undefined}
        />
      ) : (
        <PanelMessage>{view.unavailable}</PanelMessage>
      )}
    </div>
  );
}

const outcomeOf = (last: SideChatMessage | undefined): string => {
  if (last?.role !== "assistant" || last.ended?.kind === "failed") return "";
  if (last.ended?.kind === "stopped") return "Stopped";
  return `Answered: ${quoteLabel(last.text.replace(/[`*#>]/g, ""), 300)}`;
};

function Announced({ view }: { view: SideChatView }) {
  const answering = view.status !== "idle";
  const [said, setSaid] = useState({ answering, words: "" });
  if (said.answering !== answering)
    setSaid({ answering, words: answering ? "Answering…" : outcomeOf(view.messages.at(-1)) });
  return (
    <p role="status" className="sr-only">
      {said.words}
    </p>
  );
}

function Messages({
  threadId,
  view,
  onAdd,
  onItsWay,
  waiting,
  onTakeBack,
}: {
  threadId: ThreadId;
  view: SideChatView;
  onAdd: SideChatPage["onAdd"] | undefined;
  onItsWay: SideChatDraft | undefined;
  waiting: readonly ThreadSideQuestion[];
  onTakeBack: SideChatPage["onTakeBack"];
}) {
  const shown =
    onItsWay === undefined && waiting.length === 0
      ? view.messages
      : [...view.messages, onItsWay, ...waiting];
  const { ref, onScroll, behind, follow } = useFollowBottom<HTMLDivElement>(shown);
  const last = view.messages.at(-1);
  const answering = view.status !== "idle";
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={ref}
        role="log"
        aria-live="off"
        aria-label="Side chat"
        tabIndex={0}
        onScroll={onScroll}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 outline-none focus-visible:focus-ring-inset"
      >
        {view.messages.map((message, at) =>
          message.role === "user" ? (
            <Question key={message.id} text={message.text} about={message.about} />
          ) : (
            <Answer
              key={message.id}
              threadId={threadId}
              message={message}
              running={answering && message === last}
              onAdd={
                onAdd && ((text) => onAdd(quotedAnswer(questionBefore(view.messages, at), text)))
              }
            />
          ),
        )}
        {answering && last?.role === "user" && <Shimmer>Reading the thread…</Shimmer>}
        {onItsWay !== undefined && <Question text={onItsWay.text} about={onItsWay.about} />}
        {waiting.map((question, at) => (
          <div key={question.id} className="flex shrink-0 flex-col items-end gap-1">
            <Question text={question.text} about={question.about} />
            <p className="flex items-center gap-1 text-meta text-muted-foreground">
              {at > 0 || onItsWay !== undefined
                ? "Asked after the one above"
                : answering && "Asked when this answer is done"}
              {onTakeBack && (
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  className="px-1"
                  onClick={() => onTakeBack(question)}
                >
                  Take back
                </Button>
              )}
            </p>
          </div>
        ))}
      </div>
      {behind && (
        <Button
          variant="secondary"
          size="icon-sm"
          title="Jump to latest"
          aria-label="Jump to latest"
          className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full shadow-raised"
          onClick={follow}
        >
          <ArrowDown />
        </Button>
      )}
    </div>
  );
}

const questionBefore = (messages: readonly SideChatMessage[], at: number) =>
  messages.slice(0, at).findLast(({ role }) => role === "user")?.text;

function Question({ text, about }: SideChatDraft) {
  return (
    <div
      data-testid="side-chat-question"
      className="ml-auto flex max-w-[90%] shrink-0 flex-col gap-1.5 rounded-lg bg-(--bubble-bg) px-3 py-2 text-reading"
    >
      {about !== undefined && (
        <blockquote
          title={about}
          className="line-clamp-2 border-l-2 border-border pl-2 text-meta whitespace-pre-wrap text-muted-foreground wrap-anywhere"
        >
          {about}
        </blockquote>
      )}
      <p className="whitespace-pre-wrap wrap-anywhere">{text}</p>
    </div>
  );
}

const lookWords = ({ tool, target }: SideChatLook): string =>
  tool === "Read"
    ? `Read ${target ?? "a file"}`
    : tool === "Grep" || tool === "Glob"
      ? `Searched ${target ?? "the files"}`
      : (target ?? tool);

const looksLine = (looks: readonly SideChatLook[]): string => {
  const words = [...new Set(looks.map(lookWords))];
  const newest = words.at(-1) ?? "";
  return words.length <= 1 ? newest : `${newest} and ${words.length - 1} more`;
};

function Answer({
  threadId,
  message,
  running,
  onAdd,
}: {
  threadId: ThreadId;
  message: SideChatMessage;
  running: boolean;
  onAdd: ((text: string) => void) | undefined;
}) {
  const { text, looks = [], ended } = message;
  const phone = usePhone();
  const add = () => {
    if (onAdd !== undefined) return onAdd(text);
    useTextNotesStore.getState().add(threadId, {
      id: crypto.randomUUID(),
      source: { kind: "sideChat", label: "the side chat" },
      quote: text,
      note: "",
    });
    if (phone) useLayoutStore.getState().setPanelExpanded(false);
  };
  return (
    <div
      data-testid="side-chat-answer"
      className="flex min-w-0 shrink-0 flex-col gap-1.5 text-reading [&_ol]:pl-5 [&_ul]:pl-5"
    >
      {looks.length > 0 && (
        <p
          title={looks.map(lookWords).join("\n")}
          className="shrink-0 truncate text-meta text-muted-foreground"
        >
          {running && text === "" ? <Shimmer>{looksLine(looks)}</Shimmer> : looksLine(looks)}
        </p>
      )}
      {text !== "" && <MessageResponse isAnimating={running}>{text}</MessageResponse>}
      {running && text === "" && looks.length === 0 && <Shimmer>Thinking…</Shimmer>}
      {ended?.kind === "stopped" && <p className="text-meta text-muted-foreground">Stopped</p>}
      {ended?.kind === "failed" && (
        <FormError testId="side-chat-failed" message={ended.message} className="w-fit" />
      )}
      {!running && text !== "" && (
        <div className="flex items-center gap-1">
          <Button variant="outline" size="sm" data-testid="side-chat-add" onClick={add}>
            Add to thread
          </Button>
          <CopyButton command={text} testId="side-chat-copy" what="answer" />
        </div>
      )}
    </div>
  );
}

const takeLeftCursor = (field: HTMLTextAreaElement) => {
  if (document.activeElement?.contains(field) !== true) return;
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
};

function Ask({
  threadId,
  view,
  asking: { draft, setDraft, ask },
  field,
  inPage,
}: {
  threadId: ThreadId;
  view: SideChatView;
  asking: Asking;
  field: RefObject<HTMLTextAreaElement | null>;
  inPage: boolean;
}) {
  const api = useApi();
  const focus = useSideChatStore((s) => s.focus);
  const ownKey = useServerSettings((s) => (s.settings ? sendKeyOf(s.settings) : undefined));
  const sendKey = inPage ? "enter" : ownKey;
  const stop = useMutation({ mutationFn: () => api.stopSideChat(threadId) });
  const clear = useMutation({ mutationFn: () => api.clearSideChat(threadId) });
  const answering = view.status !== "idle";
  const ready = !answering && !ask.isPending && draft.text.trim() !== "";
  const error = ask.error ?? stop.error ?? clear.error;
  const submit = () => {
    if (!ready) return;
    ask.mutate({ text: draft.text.trim(), about: draft.about });
    setDraft({ text: "" });
  };
  useLayoutSync(() => {
    if (focus > 0) field.current?.focus();
  }, [focus, field]);
  useLayoutSync(() => {
    if (inPage && field.current !== null) takeLeftCursor(field.current);
  }, [inPage, field]);
  return (
    <form
      className="flex shrink-0 flex-col gap-2 border-t border-border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {error && <FormError testId="side-chat-error" message={errorMessage(error)} />}
      {draft.about !== undefined && (
        <div
          data-testid="side-chat-about"
          className="flex w-fit max-w-full items-center gap-1 rounded-md border border-border py-0.5 pr-1 pl-2 text-meta"
        >
          <span title={draft.about} className="truncate text-muted-foreground">
            “{quoteLabel(draft.about, 60)}”
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Remove the passage"
            aria-label="Remove the passage"
            onClick={() => {
              setDraft({ text: draft.text });
              field.current?.focus();
            }}
          >
            <X />
          </Button>
        </div>
      )}
      <textarea
        ref={field}
        aria-label="Ask the side chat"
        placeholder="Ask a question"
        rows={2}
        maxLength={SIDE_CHAT_TEXT_MAX}
        value={draft.text}
        onChange={(event) => setDraft({ ...draft, text: event.target.value })}
        onKeyDown={(event) => {
          const { nativeEvent: key } = event;
          const sends =
            enterSends(key, sendKey) ||
            (key.key === "Enter" && (key.metaKey || key.ctrlKey) && !key.isComposing);
          if (!sends) return;
          event.preventDefault();
          event.stopPropagation();
          submit();
        }}
        className="max-h-48 w-full resize-none rounded-md border border-input bg-transparent px-3 py-2 text-reading outline-none [field-sizing:content] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
      />
      <div className="flex items-center justify-end gap-2">
        {view.messages.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mr-auto"
            disabled={clear.isPending}
            onClick={() => {
              clear.mutate();
              field.current?.focus();
            }}
          >
            Clear
          </Button>
        )}
        {answering ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={stop.isPending}
            onClick={() => stop.mutate()}
          >
            Stop
          </Button>
        ) : (
          <Button type="submit" size="sm" disabled={!ready}>
            Ask
          </Button>
        )}
      </div>
    </form>
  );
}
