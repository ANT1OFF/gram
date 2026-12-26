import type { ThreadId } from "@gram/contracts";
import { Check, Rocket } from "lucide-react";
import { useRef, useState, type RefObject } from "react";

import { useServes } from "@/api/use-serves";
import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { openThreadPanel } from "@/components/git-badges";
import { Button } from "@/components/ui/button";
import { takeTray, useTrayCount } from "@/composer/context-tray";
import { useShortcut } from "@/keyboard/registry";
import { useShortcutHint, withHint } from "@/keyboard/use-shortcut-hint";
import { focusPaneComposer } from "@/shell/pane-focus";
import { useLayoutStore } from "@/stores/layout";
import { useThreadsStore } from "@/stores/threads";
import { useThreadDialogs } from "@/thread/thread-dialogs-store";

import { useShipStore } from "./work-ship";
import { reviewablePr, useLooksGood, useSetLooksGood } from "./work-review";

/**
 * What a person says about an open piece of work: that it looks good, or what to change. Comments
 * written on its changes take the filled button's place until they are sent. `onNext` goes to the
 * next one to look at, once this one is answered.
 */
export function WorkActions({
  worker,
  pane,
  onNext,
  onAsk,
  size = "xs",
}: {
  worker: ThreadId;
  pane: RefObject<HTMLElement | null>;
  onNext: () => void;
  /** Goes to where the person can write to the agent. */
  onAsk: () => void;
  size?: "xs" | "default";
}) {
  const api = useApi();
  const summary = useThreadsStore((s) => s.byId[worker]);
  const pr = reviewablePr(summary);
  const workspaceId = summary?.thread.workspaceId;
  const pinned = useServes("pr.mergeReviewed");
  const shipping = useShipStore((s) => workspaceId && s.runs[workspaceId]?.running);
  const approved = useLooksGood();
  const good = pr !== undefined && approved.has(pr.key);
  const setGood = useSetLooksGood();
  const comments = useTrayCount(worker);
  const [sending, setSending] = useState(false);
  const goodKeys = useShortcutHint("work.good");
  const changeKeys = useShortcutHint("work.change");

  const say = async (on: boolean, confirm = false) => {
    if (pr === undefined || sending) return;
    if (on && !confirm) onNext();
    if (confirm) setSending(true);
    try {
      await setGood(pr.key, on);
      if (confirm && workspaceId && pinned && pane.current?.isConnected) {
        useShipStore.getState().show(workspaceId, pr.key);
      }
    } catch (error) {
      useThreadDialogs.getState().fail(`Couldn't save that: ${errorMessage(error)}`);
    } finally {
      if (confirm) setSending(false);
    }
  };
  const send = async () => {
    if (sending) return;
    const tray = takeTray(worker);
    setSending(true);
    try {
      if (good) await setGood(pr.key, false);
      await api.send(worker, { text: tray.message("") });
      onNext();
    } catch (error) {
      tray.restore();
      useThreadDialogs.getState().fail(`Couldn't send the comments: ${errorMessage(error)}`);
    } finally {
      setSending(false);
    }
  };
  const ask = () => {
    if (comments > 0) return void send();
    onAsk();
  };
  const inPane = () => pane.current?.contains(document.activeElement) === true;
  useShortcut(
    {
      id: "work.good",
      keys: "a",
      label: "Looks good",
      group: "Navigation",
      focusScope: inPane,
      when: () => comments === 0,
      run: () => void say(!good),
    },
    pr !== undefined,
  );
  useShortcut(
    {
      id: "work.change",
      keys: "r",
      label: "Ask for changes, or send your comments",
      group: "Navigation",
      focusScope: inPane,
      run: ask,
    },
    pr !== undefined || comments > 0,
  );

  if (comments > 0) {
    return (
      <Button
        size={size}
        data-testid="work-send-comments"
        title={withHint("Send them to the agent", changeKeys)}
        disabled={sending}
        className={size === "xs" ? "h-7 shrink-0" : "h-11 flex-1"}
        onClick={() => void send()}
      >
        {comments === 1 ? "Send 1 comment" : `Send ${comments} comments`}
      </Button>
    );
  }
  if (pr === undefined) return null;
  return (
    <>
      <Button
        size={size}
        variant="ghost"
        data-testid="work-ask-changes"
        title={withHint("Ask for changes", changeKeys)}
        className={size === "xs" ? "h-7 shrink-0" : "h-11 flex-1"}
        onClick={ask}
      >
        Ask for changes
      </Button>
      <Button
        size={size}
        variant={good ? "outline" : "default"}
        data-testid="work-looks-good"
        disabled={sending}
        aria-pressed={good}
        title={withHint(good ? "Take it back" : "Ready to ship", goodKeys)}
        className={size === "xs" ? "h-7 shrink-0" : "h-11 flex-1"}
        onClick={() => void say(!good)}
      >
        {good && <Check aria-hidden />}
        Looks good
      </Button>
      {pinned && workspaceId && !good && !shipping && (
        <Button
          size={size}
          variant="outline"
          data-testid="work-review-ship"
          aria-label="Looks good, review shipping this change"
          aria-haspopup="dialog"
          title="Looks good, review shipping this change"
          disabled={sending}
          className={size === "xs" ? "size-7 shrink-0 p-0" : "size-11 shrink-0 p-0"}
          onClick={() => void say(true, true)}
        >
          <Rocket aria-hidden />
        </Button>
      )}
    </>
  );
}

/** On a phone, what a person says about a worker's changes, along the foot of its Diff and PR. */
export function PhoneWorkBar({ threadId }: { threadId: ThreadId }) {
  const bar = useRef<HTMLDivElement>(null);
  const summary = useThreadsStore((s) => s.byId[threadId]);
  const comments = useTrayCount(threadId);
  const orchestrator = summary?.thread.spawnedBy?.threadId;
  if (orchestrator === undefined) return null;
  if (comments === 0 && reviewablePr(summary) === undefined) return null;
  return (
    <div
      ref={bar}
      data-testid="phone-work-bar"
      className="flex shrink-0 gap-2 border-t border-border bg-panel p-3 pb-[max(--spacing(3),env(safe-area-inset-bottom))]"
    >
      <WorkActions
        worker={threadId}
        pane={bar}
        size="default"
        onNext={() => openThreadPanel(orchestrator, "workers")}
        onAsk={() => {
          useLayoutStore.getState().setPanelExpanded(false);
          focusPaneComposer(useLayoutStore.getState().grid.focused, { always: true });
        }}
      />
    </div>
  );
}
