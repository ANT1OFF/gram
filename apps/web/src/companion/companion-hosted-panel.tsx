import type { HostedCompanionItem, HostedCompanionMessage } from "@gram/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUp } from "lucide-react";
import { useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";

import { useApi } from "@/api/context";
import { openContentUrl } from "@/api/open-external";
import { Markdown } from "@/components/ai-elements/markdown";
import { Button } from "@/components/ui/button";
import { DictationNotes, DictationStrip } from "@/dictation/composer-dictation";
import { isMac } from "@/keyboard/registry";
import { useExternalSync, useMountEffect } from "@/lib/effects";
import { formatMessageStamp } from "@/lib/time";
import { cn } from "@/lib/utils";
import { StatusDot } from "@/orchestration/status-dot";
import { Spinner } from "@/motion";

import { useUnreadResults } from "./companion-drops";
import { handBack, useCompanionHost } from "./companion-host";
import {
  cameFrom,
  hostedChoice,
  hostedName,
  nameOf,
  unansweredIn,
  workGroups,
  type HostedPick,
  type HostedSeen,
  type Sending,
  type WorkGroup,
} from "./companion-hosted";
import {
  draftHosted,
  dropHosted,
  retryHosted,
  takesMessages,
  tellHosted,
  useHostedDraft,
  useSending,
} from "./companion-hosted-store";
import { Newest } from "./companion-newest";
import { ResizeGrip, sizedStyle } from "./companion-resize";
import { sendKey } from "./companion-say";
import { useChatFollow } from "./companion-scroll";
import { useCompanionSetupReady } from "./companion-setup-storage";
import { useCompanion } from "./companion-store";
import { useTalk } from "./companion-talk";
import { leaveCompanion } from "./desktop-companion";

const MESSAGE_MAX = 8000;

type Tab = "chat" | "work";

/**
 * The companion a hosted server keeps, open beside the icon: its one conversation, and its work as
 * what needs the person, what it is at, what comes and what it finished. What waits on them leads
 * both. They decide it on the server's own page, in their browser.
 */
export function HostedPanel({ pick, seen }: { pick: HostedPick; seen: HostedSeen }) {
  const [tab, setTab] = useState<Tab>("chat");
  const id = useId();
  const sized = useCompanion((s) => s.sizes.chat);
  const unread = useUnreadResults();
  const endings = tab === "work" ? unread.items.filter((item) => item.tone === "done") : [];
  const ended = endings.map((item) => item.key).join("\n");
  const { read } = unread;
  useExternalSync(() => {
    if (ended !== "") for (const key of ended.split("\n")) read(key);
  }, [ended, read]);
  const name = nameOf(seen);
  const { view } = seen;
  const headline = view?.headline;
  const onTabKey = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = tab === "chat" ? "work" : "chat";
    setTab(next);
    document.getElementById(`${id}-${next}`)?.focus();
  };
  return (
    <section
      data-testid="companion-bubble"
      data-hosted={hostedChoice(pick)}
      aria-label={`${name}, your companion`}
      style={sizedStyle(sized)}
      data-compact={
        (sized !== undefined && (sized.width <= 300 || sized.height <= 240)) || undefined
      }
      className="companion-glass companion-panel relative flex flex-col"
    >
      <ResizeGrip surface="chat" />
      <header className="flex min-w-0 shrink-0 items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate text-body-strong" title={hostedName(pick)}>
            {name}
          </h2>
          <span
            role="status"
            data-testid="companion-headline"
            data-pose={headline?.pose}
            className={cn(
              "text-meta text-muted-foreground",
              headline?.pose === "error" ? "text-pretty" : "truncate",
              headline?.pose === "needs" && "text-status-needs",
              headline?.pose === "working" && "text-status-working",
              headline?.pose === "error" && "text-destructive",
            )}
            title={headline?.text}
          >
            {headline?.text ?? hostedName(pick)}
          </span>
        </div>
        <div
          role="tablist"
          aria-label={name}
          onKeyDown={onTabKey}
          className="companion-inset flex shrink-0 rounded-lg p-0.5"
        >
          <TabButton id={`${id}-chat`} on={tab === "chat"} onPick={() => setTab("chat")}>
            Chat
          </TabButton>
          <TabButton id={`${id}-work`} on={tab === "work"} onPick={() => setTab("work")}>
            Work
          </TabButton>
        </div>
      </header>
      {seen.problem !== undefined && <Problem seen={seen} />}
      <div
        role="tabpanel"
        aria-labelledby={`${id}-${tab}`}
        className="flex min-h-0 flex-1 flex-col gap-2"
      >
        {view === undefined ? (
          seen.problem === undefined && (
            <span className="flex items-center gap-2 text-meta text-muted-foreground">
              <Spinner /> Reading your companion…
            </span>
          )
        ) : tab === "chat" ? (
          <>
            <Waiting items={view.needs} page={view.page} onMore={() => setTab("work")} />
            <Conversation pick={pick} seen={seen} sized={sized !== undefined} />
          </>
        ) : (
          <Work groups={workGroups(view)} page={view.page} name={name} />
        )}
      </div>
      <HostedSay pick={pick} seen={seen} name={name} onSent={() => setTab("chat")} />
    </section>
  );
}

function TabButton({
  id,
  on,
  onPick,
  children,
}: {
  id: string;
  on: boolean;
  onPick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      id={id}
      type="button"
      role="tab"
      aria-selected={on}
      tabIndex={on ? 0 : -1}
      onClick={onPick}
      className={cn(
        "h-6 cursor-pointer rounded-md px-2 text-meta text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring",
        on && "bg-surface-3 font-medium text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function Problem({ seen }: { seen: HostedSeen }) {
  const host = useCompanionHost();
  const navigate = useNavigate();
  const customize = useCompanion((s) => s.setCustomizing);
  const { problem } = seen;
  if (problem === undefined) return null;
  const signIn = problem.kind === "signIn";
  const toSettings = () => {
    if (host === "window") return leaveCompanion();
    if (host === "page") leaveCompanion();
    void navigate({ to: "/settings/hosted-servers" });
  };
  return (
    <div
      role="alert"
      data-testid="companion-problem"
      data-kind={problem.kind}
      className="companion-inset flex shrink-0 flex-col gap-2 rounded-xl px-2.5 py-2 text-meta"
    >
      <span>
        {problem.text}
        <span className="text-muted-foreground">
          {signIn
            ? host === "window"
              ? ` Sign in under Settings → Machines → Hosted servers in Gram.`
              : ""
            : problem.kind === "offline"
              ? seen.view === undefined
                ? " Gram keeps trying."
                : " This is what it last said. Gram keeps trying."
              : ""}
        </span>
      </span>
      {problem.kind !== "offline" && (
        <span className="flex flex-wrap gap-1.5">
          {signIn && (
            <Button type="button" size="xs" variant="outline" onClick={toSettings}>
              {host === "window" ? "Open Gram" : "Sign in"}
            </Button>
          )}
          <Button
            type="button"
            size="xs"
            variant={signIn ? "ghost" : "outline"}
            onClick={() => customize(true)}
          >
            Change who answers
          </Button>
        </span>
      )}
    </div>
  );
}

function Waiting({
  items,
  page,
  onMore,
}: {
  items: readonly HostedCompanionItem[];
  page: string;
  onMore: () => void;
}) {
  const api = useApi();
  const [first] = items;
  if (first === undefined) return null;
  return (
    <section
      data-testid="companion-hosted-needs"
      aria-label="Waiting on you"
      className="companion-inset flex shrink-0 flex-col gap-1 rounded-xl px-2.5 py-2"
    >
      <span className="text-meta text-status-needs">{first.status ?? "Needs you"}</span>
      <span className="line-clamp-2 text-body" title={first.title}>
        {first.title}
      </span>
      <span className="flex items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => void openContentUrl(api, page)}
        >
          Decide in the browser
        </Button>
        {items.length > 1 && (
          <Button type="button" size="xs" variant="ghost" onClick={onMore}>
            {items.length - 1} more
          </Button>
        )}
      </span>
    </section>
  );
}

function Conversation({
  pick,
  seen,
  sized,
}: {
  pick: HostedPick;
  seen: HostedSeen;
  sized: boolean;
}) {
  const api = useApi();
  const choice = hostedChoice(pick);
  const sending = useSending(choice);
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useChatFollow(scroller);
  const name = nameOf(seen);
  const empty = seen.messages.length === 0 && sending.length === 0;
  const waits = seen.working || sending.some((each) => each.failed === undefined);
  const unanswered =
    seen.view?.headline.pose === "error" && sending.length === 0
      ? unansweredIn(seen.messages)
      : undefined;
  return (
    <>
      <div
        ref={scroller}
        data-testid="companion-history"
        role="log"
        aria-label={`Conversation with ${name}`}
        className={cn(
          "flex flex-col gap-2.5 overflow-y-auto overscroll-contain text-body leading-relaxed [overflow-anchor:none]",
          sized ? "min-h-0 flex-1" : "max-h-104",
        )}
      >
        {seen.more && seen.view !== undefined && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="shrink-0 self-center text-muted-foreground"
            onClick={() => void openContentUrl(api, seen.view?.page ?? pick.origin)}
          >
            Read earlier messages in the browser
          </Button>
        )}
        {empty && (
          <p className="text-muted-foreground">
            {seen.view?.started === false
              ? `${name} hasn't started yet. Say what you want done and it begins.`
              : `Say what you want done. ${name} keeps the same memory and goals wherever you write.`}
          </p>
        )}
        {seen.messages.map((message) => (
          <Message key={message.id} message={message} name={name} />
        ))}
        {unanswered !== undefined && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="shrink-0 self-end"
            onClick={() => tellHosted(api, pick, unanswered.text)}
          >
            Send it again
          </Button>
        )}
        {sending.map((each) => (
          <Unsent key={each.key} pick={pick} message={each} />
        ))}
      </div>
      <Newest follow={follow} />
      {waits && (
        <span
          role="status"
          data-testid="companion-hosted-working"
          className="flex shrink-0 items-center gap-1.5 text-meta text-muted-foreground"
        >
          <StatusDot state="working" /> {name} is working
        </span>
      )}
    </>
  );
}

const OWN =
  "companion-inset max-w-[85%] self-end rounded-lg px-2 py-1 text-meta whitespace-pre-wrap [overflow-wrap:anywhere]";

function Message({ message, name }: { message: HostedCompanionMessage; name: string }) {
  const [handed, setHanded] = useState(false);
  const at = Date.parse(message.at);
  const when = Number.isNaN(at) ? undefined : formatMessageStamp(at);
  const from = cameFrom(message);
  if (message.role === "assistant")
    return (
      <div data-reply data-testid="companion-hosted-reply" className="shrink-0" title={when}>
        <Markdown mode="static">{message.text}</Markdown>
      </div>
    );
  if (message.automatic === true)
    return (
      <span
        data-testid="companion-own-check"
        className="shrink-0 self-center text-meta text-subtle"
        title={when}
      >
        {name} checked on its work
      </span>
    );
  return (
    <div data-own className="flex shrink-0 flex-col gap-0.5" title={when}>
      {from !== undefined && (
        <span
          data-testid="companion-message-from"
          className="max-w-[85%] truncate self-end text-meta text-subtle"
        >
          {from}
        </span>
      )}
      <div data-testid="companion-own" className={OWN}>
        {message.text}
      </div>
      {message.excerpt !== undefined && (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-expanded={handed}
          className="self-end"
          onClick={() => setHanded(!handed)}
        >
          {handed ? "Hide what came with it" : "Show what came with it"}
        </Button>
      )}
      {handed && (
        <div className="companion-inset max-h-48 overflow-y-auto rounded-lg px-2 py-1 text-meta whitespace-pre-wrap text-muted-foreground">
          {message.excerpt}
        </div>
      )}
    </div>
  );
}

function Unsent({ pick, message }: { pick: HostedPick; message: Sending }) {
  const api = useApi();
  const choice = hostedChoice(pick);
  const draft = useHostedDraft(choice);
  const { failed } = message;
  const edit = () => {
    dropHosted(choice, message.key);
    draftHosted(choice, draft.trim() === "" ? message.text : `${draft.trimEnd()}\n${message.text}`);
    document.getElementById("companion-input")?.focus();
  };
  return (
    <div data-own className="flex shrink-0 flex-col gap-0.5">
      <div data-testid="companion-own" className={cn(OWN, failed === undefined && "opacity-70")}>
        {message.text}
      </div>
      {failed !== undefined && (
        <span
          role="alert"
          data-testid="companion-unsent"
          className="flex flex-wrap items-center justify-end gap-1 text-meta"
        >
          <span className="text-destructive">Not sent: {failed}</span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void retryHosted(api, pick, message)}
          >
            Try again
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={edit}>
            Edit
          </Button>
        </span>
      )}
    </div>
  );
}

function Work({
  groups,
  page,
  name,
}: {
  groups: readonly WorkGroup[];
  page: string;
  name: string;
}) {
  const api = useApi();
  const open = () => void openContentUrl(api, page);
  return (
    <div
      data-testid="companion-work"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain"
    >
      {groups.length === 0 && (
        <p className="text-body text-muted-foreground">
          Nothing under way. Say what you want done and {name} plans it.
        </p>
      )}
      {groups.map((group) => (
        <section
          key={group.key}
          data-testid="companion-work-group"
          data-group={group.key}
          aria-label={group.title}
          className="flex shrink-0 flex-col gap-1"
        >
          <h3 className="flex justify-between text-meta text-muted-foreground">
            <span className={cn(group.key === "needs" && "text-status-needs")}>{group.title}</span>
            <span className="font-mono tabular-nums">{group.rows.length}</span>
          </h3>
          <ul className="flex flex-col gap-1.5">
            {group.rows.map(({ item, nested, line, dot, edge }) => (
              <li
                key={item.id}
                data-testid="companion-work-item"
                className={cn("flex min-w-0 items-start gap-2", nested && "pl-4")}
              >
                <span className="flex h-lh items-center text-body">
                  <StatusDot state={dot} still />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="line-clamp-2 text-body" title={item.title}>
                    {item.title}
                  </span>
                  {line !== undefined && (
                    <span className="line-clamp-2 text-meta text-muted-foreground" title={line}>
                      {line}
                    </span>
                  )}
                </span>
                {edge !== undefined && (
                  <span className="max-w-28 shrink-0 truncate pt-px text-meta text-subtle">
                    {edge}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {group.key === "needs" && (
            <Button type="button" size="xs" variant="outline" className="self-start" onClick={open}>
              Decide in the browser
            </Button>
          )}
        </section>
      ))}
      {groups[0]?.key !== "needs" && (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="shrink-0 self-start text-muted-foreground"
          onClick={open}
        >
          Open {name} in the browser
        </Button>
      )}
    </div>
  );
}

function HostedSay({
  pick,
  seen,
  name,
  onSent,
}: {
  pick: HostedPick;
  seen: HostedSeen;
  name: string;
  onSent: () => void;
}) {
  const api = useApi();
  const host = useCompanionHost();
  const setupIn = useCompanionSetupReady((s) => s.ready);
  const setListening = useCompanion((s) => s.setListening);
  const choice = hostedChoice(pick);
  const text = useHostedDraft(choice);
  const input = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const returnAfter = useRef(false);
  const setText = (value: string) => draftHosted(choice, value);
  const dictation = useTalk({ input, form, text, setText });
  useMountEffect(() => {
    input.current?.focus({ preventScroll: true });
  });
  const canSend =
    setupIn && takesMessages(seen) && text.trim() !== "" && text.trim().length <= MESSAGE_MAX;
  const over = text.trim().length - MESSAGE_MAX;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const andReturn = returnAfter.current;
    returnAfter.current = false;
    if (!canSend || !tellHosted(api, pick, text.trim())) return;
    setText("");
    setListening(false);
    onSent();
    if (!andReturn) return;
    useCompanion.getState().setOpen(false);
    handBack(host);
  };
  return (
    <form
      ref={form}
      onSubmit={submit}
      onKeyDownCapture={dictation.onKeyDownCapture}
      className="companion-write flex shrink-0 flex-col gap-1"
    >
      <div className="companion-write-row">
        <label className="companion-field">
          <textarea
            id="companion-input"
            ref={input}
            rows={1}
            autoComplete="off"
            aria-label={`Message ${name}`}
            placeholder={`Message ${name}`}
            value={text}
            onChange={(event) => {
              dictation.typed();
              setText(event.target.value);
              setListening(event.target.value.trim() !== "");
            }}
            onFocus={() => setListening(text.trim() !== "")}
            onBlur={() => setListening(false)}
            aria-keyshortcuts={isMac() ? "Enter Meta+Enter" : "Enter Control+Enter"}
            onKeyDown={(event) => {
              const send = sendKey(event.nativeEvent, isMac());
              if (send === undefined) return;
              event.preventDefault();
              if (send === "repeat") return;
              returnAfter.current = send === "sendAndReturn";
              event.currentTarget.form?.requestSubmit();
            }}
            className="companion-input min-w-0 resize-none bg-transparent outline-none [field-sizing:content]"
          />
        </label>
        <Button
          type="submit"
          size="icon-sm"
          variant="ghost"
          className="companion-send rounded-full"
          aria-label="Send"
          disabled={!canSend}
        >
          <ArrowUp />
        </Button>
      </div>
      {over > 0 && (
        <span role="status" className="px-2 pb-1 text-meta text-destructive">
          {over} characters too long to send
        </span>
      )}
      {dictation.partial !== "" && <DictationStrip partial={dictation.partial} />}
      <DictationNotes dictation={dictation} />
    </form>
  );
}
