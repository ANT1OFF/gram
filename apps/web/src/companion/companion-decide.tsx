import type { QuestionChoice, ThreadId } from "@gram/contracts";
import { ArrowLeft, ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { answersInFull } from "@/inbox/inbox-detail";
import { useExternalSync, useMountEffect } from "@/lib/effects";
import { cn } from "@/lib/utils";
import { replyAction, type AskOption } from "@/orchestration/ask-model";
import type { NeedsYouItem } from "@/orchestration/needs-you-items";
import { useNeedsYouActions } from "@/orchestration/needs-you-row";
import { AskDetails } from "@/orchestration/ask-stack";
import { useAskStackStore } from "@/orchestration/ask-stack-store";
import { imageDataUrl, useCheckoutImage } from "@/panels/files/image-preview";

import { ResizeGrip, sizedStyle } from "./companion-resize";
import { useCompanion, type CompanionSheet } from "./companion-store";

/** The word a kind of ask is named by in the companion. */
export const KIND_WORD: Record<NeedsYouItem["kind"], string> = {
  approval: "Approval",
  question: "Question",
  plan: "Plan to review",
  wait: "Waiting on you",
  failure: "Failed",
  watch: "Stopped watch",
};

const close = () => useCompanion.getState().showSheet(undefined);

/**
 * The decision shown, by its key: another ask arriving or one answered elsewhere never swaps the
 * question under the person. When the shown one goes, the one now in its place shows.
 */
export function shownDecision(
  needs: readonly NeedsYouItem[],
  shown: { readonly key: string | undefined; readonly index: number },
): number {
  const found = needs.findIndex((item) => item.key === shown.key);
  return found >= 0 ? found : Math.max(0, Math.min(shown.index, needs.length - 1));
}

const decisionAt = (needs: readonly NeedsYouItem[], key: string | undefined) => {
  const index = Math.max(
    0,
    needs.findIndex((item) => item.key === key),
  );
  return { key: needs[index]?.key, index };
};

/**
 * What waits on the person, one decision at a time, in place of the chat: the question in large
 * type with its context, its options as tiles (with their pictures), a typed answer, or an
 * approval's command with its verbs. Several step through as "1 of 3"; answering the last goes back
 * to the chat. Every answer goes through the Inbox's own actions, so it clears everywhere. Focus
 * starts on each decision's heading, so a screen reader reads it and Tab reaches its options next;
 * leaving gives focus back to what had it before.
 */
export function Decide({
  needs,
  opened,
  onOpen,
  namesWorkspace = false,
}: {
  needs: readonly NeedsYouItem[];
  /** The opening: another one, as from a notice, turns to the ask it names. */
  opened: Extract<CompanionSheet, { kind: "decide" }>;
  onOpen: (threadId?: ThreadId) => void;
  /** Each ask says which workspace it is in, as when the companion follows them all. */
  namesWorkspace?: boolean;
}) {
  const sheetSize = useCompanion((s) => s.sizes.sheet);
  const [shown, setShown] = useState(() => decisionAt(needs, opened.start));
  const [turnedTo, setTurnedTo] = useState(opened);
  if (turnedTo !== opened) {
    setTurnedTo(opened);
    if (opened.start !== undefined) setShown(decisionAt(needs, opened.start));
  }
  const index = shownDecision(needs, shown);
  const item = needs[index];
  if (
    turnedTo === opened &&
    item !== undefined &&
    (item.key !== shown.key || index !== shown.index)
  )
    setShown({ key: item.key, index });
  const go = (to: number) => setShown({ key: needs[to]?.key, index: to });
  const section = useRef<HTMLElement>(null);
  useMountEffect(() => {
    const opener = document.activeElement;
    return () => {
      const active = document.activeElement;
      const lost = active === null || active === document.body || !active.isConnected;
      if (lost && opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  });
  const shownKey = item?.key;
  useExternalSync(() => {
    if (shownKey === undefined) return;
    section.current
      ?.querySelector<HTMLElement>("[data-testid='companion-decide-title']")
      ?.focus({ preventScroll: true });
  }, [shownKey]);
  if (item === undefined) return null;
  const answered = () => {
    if (needs.length === 1) close();
  };
  return (
    <section
      ref={section}
      data-testid="companion-decide"
      data-kind={item.kind}
      aria-label={`${KIND_WORD[item.kind]}: ${item.title}`}
      style={sizedStyle(sheetSize)}
      className="companion-glass companion-sheet relative flex max-h-[min(42rem,calc(100dvh-6rem))] w-[min(34rem,calc(100vw-2rem))] flex-col"
    >
      <ResizeGrip surface="sheet" />
      <header className="flex min-w-0 items-center gap-2 border-b border-edge px-3 py-2">
        <Button size="icon-sm" variant="ghost" aria-label="Back to the chat" onClick={close}>
          <ArrowLeft />
        </Button>
        <span
          data-testid="companion-decide-where"
          className="min-w-0 flex-1 truncate text-meta text-status-needs"
        >
          {[KIND_WORD[item.kind], namesWorkspace ? item.workspace : undefined, item.where]
            .filter((part) => part !== undefined)
            .join(" · ")}
        </span>
        {needs.length > 1 && (
          <span className="flex items-center gap-1 text-meta text-muted-foreground">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Previous"
              disabled={index === 0}
              onClick={() => go(index - 1)}
            >
              <ChevronLeft />
            </Button>
            <span data-testid="companion-decide-position" className="font-mono">
              {index + 1} of {needs.length}
            </span>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Next"
              disabled={index === needs.length - 1}
              onClick={() => go(index + 1)}
            >
              <ChevronRight />
            </Button>
          </span>
        )}
      </header>
      <div
        key={item.key}
        className="companion-decide-body min-h-0 flex-1 overflow-y-auto px-6 py-5"
      >
        <Decision item={item} onOpen={onOpen} onAnswered={answered} />
      </div>
    </section>
  );
}

function Decision({
  item,
  onOpen,
  onAnswered,
}: {
  item: NeedsYouItem;
  onOpen: (threadId?: ThreadId) => void;
  onAnswered: () => void;
}) {
  const base = useNeedsYouActions();
  const problems = useAskStackStore((s) => s.problems);
  const problem = item.ask?.ids.map((id) => problems[id]).find((each) => each !== undefined);
  const actions = {
    answer: (each: NeedsYouItem, option: AskOption) => {
      base.answer(each, option);
      onAnswered();
    },
    done: (each: NeedsYouItem) => {
      base.done(each);
      onAnswered();
    },
    dismissWait: (each: NeedsYouItem, note: string | undefined) => {
      base.dismissWait(each, note);
      onAnswered();
    },
  };
  const ask = item.ask;
  const inPlace = ask !== undefined && !answersInFull(ask);
  const options = inPlace
    ? ask.options.filter((o) => o.action.kind !== "open" && o.action.kind !== "board")
    : [];
  const pictures = new Map(
    (ask?.visuals?.options ?? []).map((choice) => [choice.label, choice] as const),
  );
  const approval = ask?.icon === "approval";
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h2
          data-testid="companion-decide-title"
          tabIndex={-1}
          className="font-heading text-title text-pretty outline-none"
        >
          {approval && item.command !== undefined ? (
            "Run this command?"
          ) : (
            <WithCode text={ask?.lead ?? item.title} />
          )}
        </h2>
        {ask?.context !== undefined && ask.context !== "" && (
          <p className="text-meta text-subtle">{ask.context}</p>
        )}
        {ask?.description !== undefined && (
          <p className="text-reading leading-relaxed text-muted-foreground">
            <WithCode text={ask.description} />
          </p>
        )}
      </div>
      {item.command !== undefined && (
        <pre className="companion-inset max-h-56 overflow-auto rounded-xl px-3.5 py-3 font-mono text-meta leading-relaxed whitespace-pre-wrap break-all">
          {item.command}
        </pre>
      )}
      {ask !== undefined && ask.extras.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-meta">
          {ask.extras.map((field) => (
            <div key={field.label} className="contents">
              <dt className="text-subtle">{field.label}</dt>
              <dd className="min-w-0 font-mono break-all">{field.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {ask !== undefined && (
        <div data-testid="companion-decide-details" className="text-meta">
          {ask.count > 1 && (
            <p className="mb-1 text-muted-foreground">
              Covers {ask.count} requests: {ask.members.map((member) => member.title).join(", ")}
            </p>
          )}
          <AskDetails ask={ask} open={ask.detailsOpen === true} />
        </div>
      )}
      {problem !== undefined && (
        <p
          role="alert"
          data-testid="companion-decide-problem"
          className="text-meta text-destructive"
        >
          {problem}
        </p>
      )}
      {approval ? (
        <div className="flex flex-wrap gap-2">
          {options.map((option, index) => (
            <Button
              key={option.label}
              data-testid="companion-decide-option"
              variant={
                index === 0
                  ? "default"
                  : option.action.kind === "group" && option.action.decision === "deny"
                    ? "destructive"
                    : "outline"
              }
              onClick={() => actions.answer(item, option)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      ) : (
        options.length > 0 && (
          <div
            className={cn(
              "grid gap-2.5",
              options.length > 1 && options.every((o) => o.label.length < 28) && "sm:grid-cols-2",
            )}
          >
            {options.map((option) => (
              <OptionTile
                key={option.label}
                option={option}
                picture={pictures.get(option.label)}
                threadId={ask?.visuals?.threadId}
                onPick={() => actions.answer(item, option)}
              />
            ))}
          </div>
        )
      )}
      {inPlace && (ask.freeForm !== undefined || ask.other !== undefined) && (
        <Words item={item} onSend={actions.answer} />
      )}
      {item.wait !== undefined && (
        <div className="flex flex-wrap gap-2">
          <Button data-testid="companion-decide-option" onClick={() => actions.done(item)}>
            Done
          </Button>
          <Button variant="outline" onClick={() => actions.dismissWait(item, undefined)}>
            Dismiss
          </Button>
        </div>
      )}
      {item.threadId !== undefined && (
        <Button variant="link" className="self-start px-0" onClick={() => onOpen(item.threadId)}>
          <ExternalLink />
          Open in Gram
        </Button>
      )}
    </div>
  );
}

function OptionTile({
  option,
  picture,
  threadId,
  onPick,
}: {
  option: AskOption;
  picture: QuestionChoice | undefined;
  threadId: ThreadId | undefined;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid="companion-decide-option"
      data-recommended={option.recommended === true || undefined}
      onClick={onPick}
      className={cn(
        "companion-inset flex flex-col gap-1.5 rounded-xl p-3 text-left outline-none hover:bg-surface-2 focus-visible:focus-ring",
        option.recommended === true && "ring-1 ring-primary",
      )}
    >
      {picture?.image !== undefined && threadId !== undefined && (
        <Picture threadId={threadId} path={picture.image} label={option.label} />
      )}
      <span className="flex items-center justify-between gap-2">
        <span className="text-body-strong">{option.label}</span>
        {option.recommended === true && (
          <span className="shrink-0 text-meta text-link">Recommended</span>
        )}
      </span>
      {option.description !== undefined && (
        <span className="text-meta text-muted-foreground">{option.description}</span>
      )}
    </button>
  );
}

function Picture({ threadId, path, label }: { threadId: ThreadId; path: string; label: string }) {
  const image = useCheckoutImage(threadId, path);
  const src = imageDataUrl(image.data);
  return (
    <span className="block overflow-hidden rounded-lg border border-edge bg-surface-1">
      {src === undefined ? (
        <span className="grid aspect-video place-items-center text-meta text-subtle">
          {image.isPending ? "Loading…" : "No picture"}
        </span>
      ) : (
        <img src={src} alt={label} className="block w-full" />
      )}
    </span>
  );
}

function Words({
  item,
  onSend,
}: {
  item: NeedsYouItem;
  onSend: (item: NeedsYouItem, option: AskOption) => void;
}) {
  const [text, setText] = useState("");
  const ask = item.ask!;
  const send = (event: FormEvent) => {
    event.preventDefault();
    const action = replyAction(ask, text.trim());
    if (action === undefined || text.trim() === "") return;
    onSend(item, { label: "Reply", done: "Answered", action });
    setText("");
  };
  return (
    <form onSubmit={send} className="flex flex-col gap-2">
      <label className="text-meta text-subtle" htmlFor={`decide-${item.key}`}>
        {ask.freeForm === undefined ? "Or in your own words" : "Your answer"}
      </label>
      <textarea
        id={`decide-${item.key}`}
        data-testid="companion-decide-words"
        rows={2}
        value={text}
        onChange={(event) => setText(event.target.value)}
        className="companion-inset resize-none rounded-xl px-3 py-2 text-body outline-none"
      />
      <Button
        type="submit"
        variant={text.trim() === "" ? "outline" : "default"}
        className="self-end"
        disabled={text.trim() === ""}
      >
        Send answer
      </Button>
    </form>
  );
}

function WithCode({ text }: { text: string }) {
  return text.split("`").map((part, index) =>
    index % 2 === 1 && index < text.split("`").length - 1 ? (
      <code key={index} className="rounded-sm bg-surface-2 px-1 font-mono">
        {part}
      </code>
    ) : (
      <span key={index}>{index % 2 === 1 ? `\`${part}` : part}</span>
    ),
  );
}
