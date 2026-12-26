import type { ServerEvent } from "@gram/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  CircleAlert,
  CircleCheck,
  Info,
  MessageCircleQuestion,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { focusIfConnected, focusLost } from "@/lib/use-return-focus";
import { cn } from "@/lib/utils";
import { PresenceItem, PresenceList } from "@/motion";
import { errorMessage } from "@/api/errors";
import { useThreadsStore } from "@/stores/threads";
import { useUndoToasts, type UndoToast } from "@/stores/undo-toasts";
import { dismissUnloaded, useUnloaded } from "@/stores/unloaded";

import { useToastDock } from "./toast-dock";

type Notify = Extract<ServerEvent, { type: "notify" }>;

const toastKeys = new WeakMap<object, number>();
let nextToastKey = 0;
const toastKey = (notification: object): number => {
  const known = toastKeys.get(notification);
  if (known !== undefined) return known;
  toastKeys.set(notification, ++nextToastKey);
  return nextToastKey;
};

const TOAST_MS = 6000;
const MAX_VISIBLE = 3;

const KIND: Record<Notify["kind"], { icon: LucideIcon; tone: string; label: string }> = {
  needsInput: { icon: MessageCircleQuestion, tone: "text-status-needs", label: "Needs you" },
  done: { icon: CircleCheck, tone: "text-success", label: "Done" },
  error: { icon: CircleAlert, tone: "text-destructive", label: "Error" },
  info: { icon: Info, tone: "text-info", label: "Notice" },
};

/**
 * Server `notify` events (agent notices, turn ends, errors) as a short-lived toast stack, at the
 * chat's top right (`toast-dock` in the app shell): never in the right panel, whose worker or tab
 * keeps its full height. Without the dock (a covered chat) it floats bottom-right. Which notices
 * toast at all, `stores/threads.ts` decides. Escape on a toast dismisses it.
 */
export function Toasts() {
  const navigate = useNavigate();
  const notifications = useThreadsStore((s) => s.notifications);
  const dock = useToastDock((s) => s.node);
  const [dismissed, setDismissed] = useState<ReadonlySet<object>>(() => new Set());

  const dismiss = (n: object) =>
    setDismissed(
      (prev) => new Set<object>(notifications.filter((item) => prev.has(item) || item === n)),
    );
  const listRef = useRef<HTMLOListElement>(null);
  const entryFocus = useRef<Element | null>(null);

  const dismissFocused = (n: object, item: HTMLElement, index: number) => {
    const hadFocus = item.contains(document.activeElement);
    dismiss(n);
    if (!hadFocus) return;
    setTimeout(() => {
      if (!focusLost()) return;
      const items = listRef.current?.children;
      const next = items?.[Math.min(index, items.length - 1)];
      if (!focusIfConnected(next?.querySelector("button:not(:disabled)"))) {
        focusIfConnected(entryFocus.current);
      }
    }, 0);
  };

  useEffect(() => {
    const timers = notifications
      .filter((n) => !dismissed.has(n))
      .map((n) =>
        setTimeout(
          () =>
            setDismissed(
              (prev) =>
                new Set<object>(notifications.filter((item) => prev.has(item) || item === n)),
            ),
          Math.max(0, n.at + TOAST_MS - Date.now()),
        ),
      );
    return () => timers.forEach(clearTimeout);
  }, [notifications, dismissed]);

  const unloaded = useUnloaded((s) => s.shown);
  const undos = useUndoToasts((s) => s.toasts);
  useEffect(() => {
    const timers = undos.map((toast) =>
      setTimeout(
        () => useUndoToasts.getState().dismiss(toast),
        Math.max(0, toast.at + TOAST_MS - Date.now()),
      ),
    );
    return () => timers.forEach(clearTimeout);
  }, [undos]);

  const visible = notifications.filter((n) => !dismissed.has(n)).slice(-MAX_VISIBLE);
  const docked = dock !== null;

  const list = (
    <ol
      ref={listRef}
      aria-live="polite"
      aria-label="Notifications"
      data-docked={docked}
      onFocus={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          entryFocus.current = event.relatedTarget;
        }
      }}
      className={
        docked
          ? "flex flex-col pt-2 empty:hidden"
          : "pointer-events-none fixed right-4 bottom-2 z-50 flex w-80 flex-col"
      }
    >
      <PresenceList>
        {visible.map((n, index) => {
          const kind = KIND[n.kind];
          const threadId = n.threadId;
          const open = threadId
            ? () => {
                dismiss(n);
                void navigate({ to: "/t/$threadId", params: { threadId } });
              }
            : undefined;
          return (
            <PresenceItem
              as="li"
              from="right"
              key={toastKey(n)}
              data-testid="toast"
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                dismissFocused(n, event.currentTarget, index);
              }}
              className="pointer-events-auto mb-2 flex items-start gap-2 rounded-(--radius-lg) border border-edge bg-popover p-3 text-reading text-popover-foreground shadow-(--shadow-raised)"
            >
              <kind.icon aria-hidden className={cn("mt-0.5 size-icon-row shrink-0", kind.tone)} />
              <button
                type="button"
                className="min-w-0 flex-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
                disabled={!open}
                onClick={open}
              >
                <span className="sr-only">{kind.label}: </span>
                <span className="block font-medium">{n.title}</span>
                {n.body && <span className="block text-meta text-muted-foreground">{n.body}</span>}
              </button>
              {n.action === "updateCli" && (
                <button
                  type="button"
                  className="shrink-0 rounded-sm font-medium text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => {
                    dismiss(n);
                    void navigate({ to: "/settings/diagnostics" });
                  }}
                >
                  Update
                </button>
              )}
              <button
                type="button"
                aria-label="Dismiss"
                className="shrink-0 rounded-sm text-muted-foreground transition-colors duration-(--dur-fast) outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                onClick={(event) => {
                  const item = event.currentTarget.closest("li");
                  if (item) dismissFocused(n, item, index);
                  else dismiss(n);
                }}
              >
                <X className="size-icon-row" />
              </button>
            </PresenceItem>
          );
        })}
        {undos.slice(-MAX_VISIBLE).map((toast) => (
          <UndoItem key={toastKey(toast)} toast={toast} />
        ))}
        {unloaded && <UnloadedItem key="unloaded" />}
      </PresenceList>
    </ol>
  );

  return docked ? createPortal(list, dock) : list;
}

function ActionToast({
  testId,
  title,
  body,
  action,
  onAction,
  onDismiss,
}: {
  testId: string;
  title: string;
  body?: string;
  action: string;
  onAction: () => void;
  onDismiss: () => void;
}) {
  return (
    <PresenceItem
      as="li"
      from="right"
      data-testid={testId}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onDismiss();
      }}
      className="pointer-events-auto mb-2 flex items-center gap-2 rounded-(--radius-lg) border border-edge bg-popover p-3 text-reading text-popover-foreground shadow-(--shadow-raised)"
    >
      <span className="min-w-0 flex-1 font-medium">
        {title}
        {body !== undefined && (
          <span className="block text-meta font-normal text-muted-foreground">{body}</span>
        )}
      </span>
      <button
        type="button"
        className="inline-flex shrink-0 items-center gap-1 rounded-sm font-medium text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onAction}
      >
        {action}
      </button>
      <button
        type="button"
        aria-label="Dismiss"
        className="shrink-0 rounded-sm text-muted-foreground transition-colors duration-(--dur-fast) outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onDismiss}
      >
        <X className="size-icon-row" />
      </button>
    </PresenceItem>
  );
}

function UndoItem({ toast }: { toast: UndoToast }) {
  const dismiss = () => useUndoToasts.getState().dismiss(toast);
  return (
    <ActionToast
      testId="undo-toast"
      title={toast.title}
      action="Undo"
      onAction={() => {
        dismiss();
        toast.undo().catch((error: unknown) =>
          useThreadsStore.getState().applyEvent({
            type: "notify",
            kind: "error",
            title: "Couldn't undo",
            body: errorMessage(error),
          }),
        );
      }}
      onDismiss={dismiss}
    />
  );
}

function UnloadedItem() {
  return (
    <ActionToast
      testId="unloaded-toast"
      title="That couldn't be opened"
      body="Reload to get the latest version."
      action="Reload"
      onAction={() => window.location.reload()}
      onDismiss={dismissUnloaded}
    />
  );
}
