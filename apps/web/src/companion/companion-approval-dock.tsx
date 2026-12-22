import type { ThreadId } from "@gram/contracts";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";

import { useApi } from "@/api/context";
import { serverBase } from "@/api/server-base";
import { errorMessage } from "@/api/errors";
import { respondToCard } from "@/api/respond-to-card";
import { Button } from "@/components/ui/button";
import { useExternalSync, useLatest, useLayoutSync, useSubscription } from "@/lib/effects";
import { useDelayed } from "@/lib/timers";
import { cn } from "@/lib/utils";
import { alwaysInPlace, type AskOption } from "@/orchestration/ask-model";
import { AskDetails } from "@/orchestration/ask-stack";
import { useAskStackStore } from "@/orchestration/ask-stack-store";
import type { NeedsYouItem } from "@/orchestration/needs-you-items";
import { useNeedsYouActions } from "@/orchestration/needs-you-row";
import { useThreadsStore } from "@/stores/threads";
import { MachineMarker, useThreadHost } from "@/thread/machine-marker";
import {
  alwaysAllowLabel,
  alwaysAllowOpenLabel,
  alwaysRuleLines,
  approvalReceipt,
  limitPauseAsk,
} from "@/thread/request-model";

import {
  ARM_MS,
  answeredInDock,
  asDockItems,
  askKeyOf,
  bringToFront,
  takeFocusIntent,
  type FocusIntent,
  clampOf,
  dismissFront,
  dockTitle,
  goneWhy,
  pruneDock,
  syncDock,
  useDock,
  waitingWords,
} from "./companion-dock-model";
import { threadLife } from "./companion-drafts";
import { clock } from "./companion-dock-receipt";

const COMPOSER = "companion-input";

const focusComposer = () => document.getElementById(COMPOSER)?.focus({ preventScroll: true });

const composerFocused = () => document.activeElement?.id === COMPOSER;

/**
 * The companion's approvals, one at a time, docked between the exchange and the composer: who asks
 * and where, the question, the exact command with what the same Allow covers, and the request's
 * own verbs. More step through as "1 of 3"; one that arrives only raises the count, and the card in
 * front stays until the person answers it or moves on. A card that comes into place takes no click
 * for a moment. Every answer goes through the Inbox's own actions, so it clears everywhere.
 */
export function CompanionApprovalDock({
  approvals: waiting,
  chat,
  namesWorkspace,
  onOpen,
}: {
  /** The approvals waiting now, in any order: the dock keeps the order they came in. */
  approvals: readonly NeedsYouItem[];
  /** The thread the companion talks to, whose exchange shows the receipts. */
  chat: ThreadId | undefined;
  namesWorkspace: boolean;
  onOpen: (threadId?: ThreadId) => void;
}) {
  const approvals = useMemo(() => asDockItems(waiting), [waiting]);
  const problems = useAskStackStore((s) => s.problems);
  const failed = useMemo(
    () =>
      new Set(
        approvals
          .filter((item) => item.ids.some((id) => problems[id] !== undefined))
          .map((item) => item.key),
      ),
    [approvals, problems],
  );
  useExternalSync(() => syncDock(approvals, failed), [approvals, failed]);
  const order = useDock((s) => s.order);
  const front = useDock((s) => s.front);
  const seen = useDock((s) => s.seen);
  const live = useMemo(() => new Map(approvals.map((item) => [item.key, item])), [approvals]);
  const shown = order.filter((key) => live.has(key) || (key === front && seen[key] !== undefined));
  const key =
    front !== undefined && shown.includes(front) ? front : shown.find((each) => live.has(each));
  const dock = useRef<HTMLElement>(null);
  if (key === undefined) return null;
  const item = live.get(key) ?? seen[key];
  if (item === undefined) return null;
  return (
    <section
      ref={dock}
      data-testid="companion-dock"
      data-count={shown.length}
      aria-label="Approvals"
      className="companion-dock flex min-h-0 flex-col"
    >
      <span role="status" aria-live="polite" className="sr-only">
        {waitingWords(approvals.length)}
      </span>
      <ApprovalCard
        key={`${key}|${live.has(key) ? "live" : "gone"}`}
        item={item}
        live={live.has(key)}
        chat={chat}
        approvals={approvals}
        position={{ at: shown.indexOf(key), of: shown.length }}
        namesWorkspace={namesWorkspace}
        onStep={(by) => {
          const next = shown[shown.indexOf(key) + by];
          if (next !== undefined) bringToFront(next);
        }}
        onOpen={onOpen}
        dock={dock}
      />
    </section>
  );
}

const keepFocus = (event: MouseEvent) => event.preventDefault();

const ignoreRepeat = (event: KeyboardEvent<HTMLElement>) => {
  if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
};

const press = (run: (fromComposer: boolean) => void) => (event: MouseEvent<HTMLButtonElement>) => {
  if (event.currentTarget.getAttribute("aria-disabled") === "true") return;
  run(composerFocused());
};

const placeFocus = (card: HTMLElement, intent: FocusIntent) => {
  const active = document.activeElement;
  const lost = active === null || active === document.body;
  if (!lost && card.closest("[data-testid=companion-dock]")?.contains(active) !== true) return;
  const target =
    intent === "title"
      ? card.querySelector<HTMLElement>("[data-dock-title]")
      : (card.querySelector<HTMLElement>(`[data-dock-step="${intent}"]:not(:disabled)`) ??
        card.querySelector<HTMLElement>("[data-dock-step]:not(:disabled)") ??
        card.querySelector<HTMLElement>("[data-dock-title]"));
  target?.focus({ preventScroll: true });
};

function readableRequest(body: HTMLElement | null) {
  if (
    body === null ||
    body.clientHeight === 0 ||
    body.scrollHeight > body.clientHeight ||
    body.scrollWidth > body.clientWidth ||
    body.querySelector("[data-clamped]") !== null
  )
    return false;
  const panel = body.closest(".companion-panel")?.getBoundingClientRect();
  const box = body.getBoundingClientRect();
  return (
    panel !== undefined &&
    box.top >= Math.max(0, panel.top) &&
    box.bottom <= Math.min(innerHeight, panel.bottom) &&
    box.left >= Math.max(0, panel.left) &&
    box.right <= Math.min(innerWidth, panel.right)
  );
}

function useRequestVisibility() {
  const body = useRef<HTMLDivElement>(null);
  const [readable, setReadable] = useState(false);
  useSubscription(() => {
    const element = body.current;
    if (element === null) return undefined;
    const check = () => setReadable(readableRequest(element));
    const sizes = new ResizeObserver(check);
    const observe = () => {
      sizes.disconnect();
      sizes.observe(element);
      for (const child of element.children) sizes.observe(child);
      check();
    };
    const changed = new MutationObserver(observe);
    changed.observe(element, {
      childList: true,
      attributes: true,
      attributeFilter: ["data-clamped"],
      subtree: true,
    });
    const visible = new IntersectionObserver(check, { threshold: 1 });
    visible.observe(element);
    observe();
    return () => {
      sizes.disconnect();
      changed.disconnect();
      visible.disconnect();
    };
  }, []);
  return { body, readable };
}

function ApprovalCard({
  item,
  live,
  chat,
  approvals,
  position,
  namesWorkspace,
  onStep,
  onOpen,
  dock,
}: {
  item: NeedsYouItem;
  live: boolean;
  chat: ThreadId | undefined;
  approvals: readonly NeedsYouItem[];
  position: { at: number; of: number };
  namesWorkspace: boolean;
  onStep: (by: -1 | 1) => void;
  onOpen: (threadId?: ThreadId) => void;
  dock: { readonly current: HTMLElement | null };
}) {
  const api = useApi();
  const actions = useNeedsYouActions();
  const titleId = useId();
  const ask = item.ask;
  const request = ask?.group?.entries[0]?.request;
  const always = ask === undefined || !live ? undefined : alwaysInPlace(ask);
  const [confirming, setConfirming] = useState<true | undefined>();
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<string | undefined>();
  const [whole, setWhole] = useState(false);
  const card = useRef<HTMLElement>(null);
  const { body, readable } = useRequestVisibility();
  const reviewReady = useDelayed(readable, ARM_MS);
  const armed = useDelayed(true, ARM_MS);
  const confirmArmed = useDelayed(confirming !== undefined, ARM_MS);
  const arming = !armed || (confirming !== undefined && !confirmArmed);
  useLayoutSync(() => {
    const intent = takeFocusIntent();
    if (intent !== undefined && card.current !== null) placeFocus(card.current, intent);
  }, []);
  const status = useThreadsStore((s) =>
    item.threadId === undefined ? undefined : s.byId[item.threadId]?.status,
  );
  const pending = useThreadsStore(
    (s) =>
      item.threadId !== undefined &&
      (s.byId[item.threadId]?.pendingRequests ?? []).some((each) => item.ids.includes(each.id)),
  );
  const host = useThreadHost(item.threadId);
  const problems = useAskStackStore((s) => s.problems);
  const sentVerb = useDock((s) => s.sentVerb);
  const problem = item.ids.map((id) => problems[id]).find((each) => each !== undefined);
  const sentHere = sentVerb[item.key];
  const sentBefore =
    sentHere === undefined
      ? Object.values(sentVerb).find((each) => each.ids.some((id) => item.ids.includes(id)))
      : undefined;
  const title = dockTitle(item);
  const command = ask?.command;
  const clamp = command === undefined ? undefined : clampOf(command);
  const pause = request?.kind === "approval" ? limitPauseAsk(request) : undefined;
  const opens = ask === undefined || ask.options.every((option) => option.action.kind === "open");
  const verbs = (ask?.options ?? []).filter((option) => option.action.kind === "group");
  const liveKeys = new Set(approvals.map((each) => each.key));
  const latestLive = useLatest(liveKeys);
  const ruleBox = useRef<HTMLDivElement>(null);
  useLayoutSync(() => {
    if (confirming === undefined) return;
    if (card.current?.contains(document.activeElement) === true)
      ruleBox.current?.focus({ preventScroll: true });
    ruleBox.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [confirming]);

  const settleFocus = (fromComposer: boolean) => {
    const active = document.activeElement;
    const lost = active === null || active === document.body;
    if (fromComposer) {
      if (lost || composerFocused() || dock.current?.contains(active) === true) focusComposer();
      return;
    }
    if (dock.current?.contains(active) !== true) return;
    if (useDock.getState().front !== undefined) useDock.setState({ focusIntent: "title" });
    else focusComposer();
  };

  const current = () => {
    const now = approvals.find((each) => each.key === item.key);
    return now?.ask === undefined ? undefined : { item: now, ask: now.ask };
  };

  const reviewed = () => {
    const element = body.current;
    if (
      !reviewReady ||
      element === null ||
      !readableRequest(element) ||
      !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    )
      return false;
    const panel = element.closest(".companion-panel");
    const box = element.getBoundingClientRect();
    for (const cover of panel?.querySelectorAll(".companion-peek, .companion-tools[data-open]") ??
      []) {
      const rect = cover.getBoundingClientRect();
      if (
        rect.bottom > box.top &&
        rect.top < box.bottom &&
        rect.left < box.right &&
        rect.right > box.left
      )
        return false;
    }
    return true;
  };

  const send = (option: AskOption, fromComposer: boolean, retrying = false) => {
    if (arming || saving) return;
    const now = current();
    if (retrying && (now === undefined || useDock.getState().sentVerb[now.item.key] === undefined))
      return;
    const chosen = now?.ask.options.find(
      (each) =>
        each.label === option.label &&
        each.action.kind === "group" &&
        option.action.kind === "group" &&
        each.action.decision === option.action.decision,
    );
    if (now === undefined || chosen === undefined || chosen.action.kind !== "group") return;
    if ((retrying || chosen.action.decision !== "deny") && !reviewed()) return;
    actions.answer(now.item, chosen);
    answeredInDock(
      now.item.key,
      liveKeys,
      {
        ids: now.item.ids,
        label: chosen.done,
        subject: now.item.command ?? title,
        decision: chosen.action.decision === "deny" ? "deny" : "allow",
        held: now.ask.key,
        chat,
        life: chat === undefined ? undefined : threadLife(chat),
        state: "held",
      },
      {
        label: chosen.label,
        decision: chosen.action.decision === "deny" ? "deny" : "allow",
        ids: now.item.ids,
      },
    );
    settleFocus(fromComposer);
  };

  const saveAlways = async (fromComposer: boolean) => {
    if (arming || saving || confirming === undefined || !reviewed()) return;
    const now = current();
    const eligible = now === undefined ? undefined : alwaysInPlace(now.ask);
    if (now === undefined || eligible === undefined) return;
    const base = serverBase();
    const life = chat === undefined ? undefined : threadLife(chat);
    setSaving(true);
    setRefused(undefined);
    try {
      await respondToCard(api, eligible.threadId, eligible.request, {
        kind: "approval",
        decision: "allow",
        scope: "always",
      });
      if (serverBase() !== base) {
        setSaving(false);
        return;
      }
      const receipt = approvalReceipt(eligible.request, "always");
      answeredInDock(
        now.item.key,
        latestLive.current,
        {
          ids: now.item.ids,
          label: receipt.label,
          subject: receipt.subject,
          decision: "always",
          chat,
          life,
          state: "sent",
        },
        { label: alwaysAllowLabel(eligible.rules.length), decision: undefined, ids: now.item.ids },
      );
      pruneDock(useThreadsStore.getState());
      settleFocus(fromComposer);
    } catch (error) {
      setRefused(errorMessage(error));
      setSaving(false);
    }
  };

  const step = (by: -1 | 1) => {
    if (position.at + by < 0 || position.at + by >= position.of) return;
    if (card.current?.contains(document.activeElement) === true)
      useDock.setState({ focusIntent: by === -1 ? "prev" : "next" });
    onStep(by);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (confirming !== undefined) setConfirming(undefined);
      focusComposer();
      return;
    }
    const onStepper =
      event.target instanceof Element && event.target.closest("[data-dock-stepper]") !== null;
    if (onStepper && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      step(event.key === "ArrowLeft" ? -1 : 1);
    }
  };

  const verbProps = (testId: string) => ({
    size: "sm" as const,
    "data-testid": testId,
    "aria-disabled": arming || saving || undefined,
    "data-arming": arming || undefined,
    onMouseDown: keepFocus,
    className:
      "transition-opacity duration-500 data-[arming]:cursor-default data-[arming]:opacity-50 motion-reduce:transition-none",
  });

  const approvalProps = (testId: string) => ({
    ...verbProps(testId),
    "aria-disabled": arming || saving || !reviewReady || undefined,
    "data-arming": arming || !reviewReady || undefined,
  });
  const deny = verbs.find(
    (option) => option.action.kind === "group" && option.action.decision === "deny",
  );

  const where = [item.where, namesWorkspace ? item.workspace : undefined]
    .filter((part) => part !== undefined && part !== "")
    .join(" · ");
  const checkouts = (ask?.members ?? []).flatMap((member) =>
    member.checkout === undefined ? [] : [member.checkout.path],
  );
  const retry =
    live && problem !== undefined && sentHere !== undefined && refused === undefined
      ? verbs.find((option) => option.label === sentHere.label)
      : undefined;
  const problemText =
    refused !== undefined
      ? `${alwaysAllowLabel(always?.rules.length ?? 1)} didn't reach Gram. ${refused}`
      : problem === undefined
        ? undefined
        : retry !== undefined
          ? `${retry.label} didn't reach Gram. ${problem}`
          : sentBefore !== undefined
            ? `${sentBefore.label} ${sentBefore.ids.every((id) => problems[id] !== undefined) ? "didn't reach" : "only partly reached"} Gram, and this has changed since: read it again before you answer. ${problem}`
            : problem;

  return (
    <article
      ref={card}
      role="group"
      aria-labelledby={titleId}
      data-testid="companion-dock-card"
      data-key={askKeyOf(item.key)}
      data-version={item.key}
      data-live={live || undefined}
      data-confirming={confirming !== undefined || undefined}
      onKeyDown={onKeyDown}
      className={cn(
        "companion-request flex min-h-0 flex-col border",
        live ? "border-status-needs-mark" : "border-edge",
      )}
    >
      <div
        ref={body}
        className="companion-request-body flex flex-col overflow-y-auto overscroll-contain"
      >
        <header className="flex shrink-0 items-start gap-1.5 text-meta text-muted-foreground">
          <span
            data-testid="companion-dock-where"
            className="min-w-0 flex-1 [overflow-wrap:anywhere]"
          >
            {where}
            {live && (
              <>
                {where === "" ? "" : " · "}
                <span className="text-status-needs">Approval</span>
              </>
            )}
          </span>
          {position.of > 1 ? (
            <span data-dock-stepper className="flex shrink-0 items-center gap-0.5 font-mono">
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Previous approval"
                data-dock-step="prev"
                disabled={position.at === 0}
                onMouseDown={keepFocus}
                onClick={() => step(-1)}
                className="size-5.5"
              >
                <ChevronLeft />
              </Button>
              <span data-testid="companion-dock-position">
                {position.at + 1} of {position.of}
              </span>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Next approval"
                data-dock-step="next"
                disabled={position.at === position.of - 1}
                onMouseDown={keepFocus}
                onClick={() => step(1)}
                className="size-5.5"
              >
                <ChevronRight />
              </Button>
            </span>
          ) : (
            item.at !== undefined && (
              <time
                dateTime={new Date(item.at).toISOString()}
                className="shrink-0 font-mono text-subtle"
              >
                {clock(item.at)}
              </time>
            )
          )}
        </header>
        <h3
          id={titleId}
          tabIndex={-1}
          data-dock-title
          data-testid="companion-dock-title"
          className="rounded-sm text-body font-semibold [overflow-wrap:anywhere] outline-none focus-visible:focus-ring"
        >
          {title}
        </h3>
        {command !== undefined && clamp !== undefined && (
          <>
            <pre
              data-testid="companion-dock-command"
              data-clamped={(clamp.clamped && !whole) || undefined}
              className={cn(
                "shrink-0 font-mono text-meta whitespace-pre-wrap [overflow-wrap:anywhere]",
                clamp.clamped && !whole && "max-h-[5.875rem] overflow-hidden",
              )}
            >
              {command}
              {ask !== undefined && ask.count > 1 && (
                <span className="text-muted-foreground"> × {ask.count}</span>
              )}
            </pre>
            {clamp.clamped && (
              <button
                type="button"
                data-testid="companion-dock-more"
                aria-expanded={whole}
                onClick={() => setWhole(!whole)}
                className="cursor-pointer self-start rounded-sm text-meta text-link outline-none hover:underline focus-visible:focus-ring"
              >
                {whole ? "Show less" : `Show all ${clamp.lines} lines`}
              </button>
            )}
          </>
        )}
        {pause !== undefined ? (
          <p className="text-meta text-muted-foreground">{pause.description}</p>
        ) : (
          ask?.description !== undefined &&
          ask.description.trim() !== "" &&
          !sameWords(ask.description, title) && (
            <p className="text-meta text-muted-foreground">{ask.description}</p>
          )
        )}
        {opens && live && (
          <p className="text-meta text-muted-foreground">
            This needs reading in full, so it opens in Gram.
          </p>
        )}
        <Facts
          extras={(ask?.extras ?? []).filter((field) => !sameWords(field.value, title))}
          checkouts={checkouts}
          count={ask?.count ?? 1}
          who={ask?.members.map((member) => member.title) ?? []}
          blockedPath={request?.kind === "approval" ? request.blockedPath : undefined}
          reason={request?.kind === "approval" ? request.decisionReason : undefined}
          host={host}
        />
        {ask !== undefined && live && !opens && (
          <div className="text-meta">
            <AskDetails ask={ask} open={ask.detailsOpen === true} />
          </div>
        )}
        {!live && (
          <p data-testid="companion-dock-gone" className="text-meta text-muted-foreground">
            {goneWhy(item, approvals, status, pending)}
          </p>
        )}
        {live && problemText !== undefined && (
          <p
            role="alert"
            data-testid="companion-dock-problem"
            className="text-meta text-destructive"
          >
            {problemText}
          </p>
        )}
        {confirming !== undefined && always !== undefined && (
          <div
            ref={ruleBox}
            tabIndex={-1}
            data-testid="companion-dock-rule"
            role="group"
            aria-label="What Always allow saves"
            className="flex shrink-0 flex-col gap-1 rounded-lg border border-edge px-2 py-1.5 text-meta outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {always.rules.map((rule, index) => {
              const lines = alwaysRuleLines(rule);
              return (
                <dl
                  key={`${rule.rule}:${index}`}
                  className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5"
                >
                  <dt className="text-muted-foreground">Rule</dt>
                  <dd>
                    <code className="font-mono break-all">{lines.rule}</code>
                  </dd>
                  <dt className="text-muted-foreground">Applies to</dt>
                  <dd>{lines.appliesTo}</dd>
                  {lines.savedIn !== undefined && (
                    <>
                      <dt className="text-muted-foreground">Saved in</dt>
                      <dd className="break-all">{lines.savedIn}</dd>
                    </>
                  )}
                </dl>
              );
            })}
          </div>
        )}
      </div>
      <div
        data-testid="companion-dock-verbs"
        className="flex shrink-0 flex-wrap items-center gap-1.5"
      >
        {!live ? (
          <Button
            {...verbProps("companion-dock-dismiss")}
            variant="ghost"
            onClick={press((fromComposer) => {
              dismissFront(liveKeys);
              settleFocus(fromComposer);
            })}
          >
            Dismiss
          </Button>
        ) : (
          <>
            <div className="companion-choices grid min-w-0">
              {(opens || !readable) && (
                <Button
                  {...verbProps("companion-dock-open")}
                  variant="outline"
                  className="col-start-1 row-start-1 self-start justify-self-start"
                  onClick={press(() => onOpen(item.threadId))}
                >
                  Open in Gram
                </Button>
              )}
              {!opens && (
                <div
                  inert={!readable}
                  className={cn(
                    "col-start-1 row-start-1 flex flex-wrap items-center gap-1.5",
                    !readable && "invisible",
                  )}
                >
                  {pause !== undefined ? (
                    verbs.map((option, index) => (
                      <Button
                        key={option.label}
                        {...approvalProps("companion-dock-verb")}
                        variant={index === 0 ? "default" : "outline"}
                        onClick={press((fromComposer) => send(option, fromComposer))}
                      >
                        {option.label}
                      </Button>
                    ))
                  ) : (
                    <>
                      {retry !== undefined && (
                        <Button
                          {...approvalProps("companion-dock-retry")}
                          variant="default"
                          onClick={press((fromComposer) => send(retry, fromComposer, true))}
                        >
                          Retry
                        </Button>
                      )}
                      {(ask?.options ?? []).map((option) => {
                        if (option.action.kind === "open") {
                          if (
                            option.action.always !== true ||
                            always === undefined ||
                            retry !== undefined
                          )
                            return null;
                          return (
                            <Button
                              key={option.label}
                              {...approvalProps("companion-dock-always")}
                              variant="outline"
                              aria-expanded={confirming !== undefined}
                              pending={saving}
                              pendingLabel="Saving…"
                              onKeyDown={ignoreRepeat}
                              onClick={press((fromComposer) => {
                                if (!reviewed()) return;
                                if (confirming === undefined) setConfirming(true);
                                else void saveAlways(fromComposer);
                              })}
                            >
                              {confirming === undefined
                                ? alwaysAllowOpenLabel(always.rules.length)
                                : alwaysAllowLabel(always.rules.length)}
                            </Button>
                          );
                        }
                        if (option.action.kind !== "group" || option === retry) return null;
                        if (option === deny || confirming !== undefined) return null;
                        return (
                          <Button
                            key={option.label}
                            {...approvalProps("companion-dock-allow")}
                            variant={retry === undefined ? "default" : "outline"}
                            onClick={press((fromComposer) => send(option, fromComposer))}
                          >
                            {option.label}
                          </Button>
                        );
                      })}
                    </>
                  )}
                </div>
              )}
            </div>
            {confirming !== undefined && (
              <Button
                {...verbProps("companion-dock-always-back")}
                variant="ghost"
                onClick={press(() => {
                  setConfirming(undefined);
                  setRefused(undefined);
                })}
              >
                Back
              </Button>
            )}
            {!opens && pause === undefined && deny !== undefined && deny !== retry && (
              <Button
                {...verbProps("companion-dock-deny")}
                variant="ghost"
                onClick={press((fromComposer) => send(deny, fromComposer))}
              >
                {deny.label}
              </Button>
            )}
          </>
        )}
      </div>
    </article>
  );
}

function Facts({
  extras,
  checkouts,
  count,
  who,
  blockedPath,
  reason,
  host,
}: {
  extras: readonly { readonly label: string; readonly value: string }[];
  checkouts: readonly string[];
  count: number;
  who: readonly string[];
  blockedPath: string | undefined;
  reason: string | undefined;
  host: ReturnType<typeof useThreadHost>;
}) {
  const places = [...new Set(checkouts)];
  const names = [...new Set(who)];
  const parts = [
    ...(count > 1 ? [`${count} requests from ${names.join(", ")}`] : []),
    ...(places.length === 1 ? [`in ${places[0]}`] : []),
    ...extras.map((field) => `${field.label.toLowerCase()} ${field.value}`),
  ];
  if (parts.length === 0 && host === undefined && blockedPath === undefined && reason === undefined)
    return null;
  return (
    <div data-testid="companion-dock-facts" className="flex flex-col gap-0.5 text-meta text-subtle">
      {(parts.length > 0 || host !== undefined) && (
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 [overflow-wrap:anywhere]">
          {parts.length > 0 && <span className="min-w-0">{parts.join(" · ")}</span>}
          {host !== undefined && <MachineMarker hostId={host} />}
        </span>
      )}
      {blockedPath !== undefined && (
        <span className="font-mono text-destructive [overflow-wrap:anywhere]">
          Outside the workspace: {blockedPath}
        </span>
      )}
      {reason !== undefined && <span>{reason}</span>}
    </div>
  );
}

const plainWords = (text: string) =>
  text
    .trim()
    .replace(/[.?!:;,]+$/u, "")
    .toLowerCase();

const sameWords = (a: string, b: string): boolean => plainWords(a) === plainWords(b);
