import type { SideChatLook, SideChatMessage, ThreadId } from "@gram/contracts";
import { sendKeyOf, SIDE_CHAT_TEXT_MAX } from "@gram/contracts";
import { useMutation } from "@tanstack/react-query";
import { ArrowDown, MessageCircleMore, X } from "lucide-react";
import { useRef, useState } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { MessageResponse } from "@/components/ai-elements/message";
import { EmptyState } from "@/components/empty-state";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { enterSends } from "@/composer/send-key";
import { useLayoutSync, useSubscription } from "@/lib/effects";
import { useFollowBottom } from "@/lib/use-follow-bottom";
import { usePhone } from "@/lib/use-phone";
import { Shimmer } from "@/motion";
import { PanelMessage } from "@/panels/panel-message";
import { useServerSettings } from "@/settings-sync/store";
import { useLayoutStore } from "@/stores/layout";
import { quoteLabel, useTextNotesStore } from "@/stores/text-notes";
import { CopyButton } from "@/thread/copy-command";

import { useSideChatDraft, useSideChatStore, type SideChatView } from "./side-chat-store";

/**
 * Questions beside a thread, answered while its agent works by a session that can only read. The
 * agent sees none of it until an answer is added to the thread.
 */
export function SideChatPanel({ threadId }: { threadId: ThreadId }) {
  const api = useApi();
  const view = useSideChatStore((s) => s.views[threadId]);
  const [failed, setFailed] = useState<string>();
  useSubscription(() => {
    const ended = new AbortController();
    const { heard } = useSideChatStore.getState();
    const follow = async () => {
      for await (const event of api.sideChatFeed(threadId, ended.signal)) heard(threadId, event);
    };
    follow().catch((error: unknown) => {
      if (!ended.signal.aborted) setFailed(errorMessage(error));
    });
    return () => ended.abort();
  }, [api, threadId]);

  if (view === undefined)
    return failed !== undefined ? (
      <PanelMessage>{failed}</PanelMessage>
    ) : (
      <PanelMessage loading>Opening the side chat…</PanelMessage>
    );
  if (view.unavailable !== undefined && view.messages.length === 0)
    return <PanelMessage icon={MessageCircleMore}>{view.unavailable}</PanelMessage>;
  return (
    <div data-testid="side-chat" className="flex min-h-0 flex-1 flex-col">
      {view.messages.length === 0 ? (
        <EmptyState
          icon={MessageCircleMore}
          title="Ask about this thread"
          line="The agent keeps working."
          className="flex-1 justify-center"
        />
      ) : (
        <Messages threadId={threadId} view={view} />
      )}
      {view.unavailable === undefined ? (
        <Ask threadId={threadId} view={view} />
      ) : (
        <PanelMessage>{view.unavailable}</PanelMessage>
      )}
    </div>
  );
}

function Messages({ threadId, view }: { threadId: ThreadId; view: SideChatView }) {
  const { ref, onScroll, behind, follow } = useFollowBottom<HTMLDivElement>(view.messages);
  const last = view.messages.at(-1);
  const answering = view.status !== "idle";
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={ref}
        role="log"
        aria-label="Side chat"
        tabIndex={0}
        onScroll={onScroll}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 outline-none focus-visible:focus-ring-inset"
      >
        {view.messages.map((message) =>
          message.role === "user" ? (
            <Question key={message.id} message={message} />
          ) : (
            <Answer
              key={message.id}
              threadId={threadId}
              message={message}
              running={answering && message === last}
            />
          ),
        )}
        {answering && last?.role === "user" && <Shimmer>Reading the thread…</Shimmer>}
      </div>
      {behind && (
        <Button
          variant="secondary"
          size="icon-sm"
          title="Jump to latest"
          className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full shadow-raised"
          onClick={follow}
        >
          <ArrowDown />
        </Button>
      )}
    </div>
  );
}

function Question({ message }: { message: SideChatMessage }) {
  return (
    <div
      data-testid="side-chat-question"
      className="ml-auto flex max-w-[90%] flex-col gap-1.5 rounded-lg bg-(--bubble-bg) px-3 py-2 text-reading"
    >
      {message.about !== undefined && (
        <blockquote
          title={message.about}
          className="line-clamp-2 border-l-2 border-border pl-2 text-meta whitespace-pre-wrap text-muted-foreground wrap-anywhere"
        >
          {message.about}
        </blockquote>
      )}
      <p className="whitespace-pre-wrap wrap-anywhere">{message.text}</p>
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
}: {
  threadId: ThreadId;
  message: SideChatMessage;
  running: boolean;
}) {
  const { text, looks = [], ended } = message;
  const phone = usePhone();
  const add = () => {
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
      className="flex min-w-0 flex-col gap-1.5 text-reading [&_ol]:pl-5 [&_ul]:pl-5"
    >
      {looks.length > 0 && (
        <p
          title={looks.map(lookWords).join("\n")}
          className="truncate text-meta text-muted-foreground"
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

function Ask({ threadId, view }: { threadId: ThreadId; view: SideChatView }) {
  const api = useApi();
  const draft = useSideChatDraft(threadId);
  const setDraft = useSideChatStore((s) => s.setDraft);
  const focus = useSideChatStore((s) => s.focus);
  const sendKey = useServerSettings((s) => (s.settings ? sendKeyOf(s.settings) : undefined));
  const field = useRef<HTMLTextAreaElement>(null);
  const ask = useMutation({
    mutationFn: () => api.askSideChat(threadId, { text: draft.text.trim(), about: draft.about }),
    onSuccess: () => setDraft(threadId, { text: "" }),
  });
  const stop = useMutation({ mutationFn: () => api.stopSideChat(threadId) });
  const clear = useMutation({ mutationFn: () => api.clearSideChat(threadId) });
  const answering = view.status !== "idle";
  const ready = !answering && !ask.isPending && draft.text.trim() !== "";
  const error = ask.error ?? stop.error ?? clear.error;
  useLayoutSync(() => {
    if (focus > 0) field.current?.focus();
  }, [focus]);
  return (
    <form
      className="flex shrink-0 flex-col gap-2 border-t border-border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) ask.mutate();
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
            onClick={() => setDraft(threadId, { text: draft.text })}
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
        onChange={(event) => setDraft(threadId, { ...draft, text: event.target.value })}
        onKeyDown={(event) => {
          const { nativeEvent: key } = event;
          const sends =
            enterSends(key, sendKey) ||
            (key.key === "Enter" && (key.metaKey || key.ctrlKey) && !key.isComposing);
          if (!sends) return;
          event.preventDefault();
          event.stopPropagation();
          if (ready) ask.mutate();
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
            onClick={() => clear.mutate()}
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
