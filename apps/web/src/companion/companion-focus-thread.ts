import type { Thread, ThreadId } from "@gram/contracts";
import { useCallback, useMemo, useState } from "react";

import { useApi } from "@/api/context";
import { useThreadFeed } from "@/stores/feeds";
import { useThreadsStore } from "@/stores/threads";

import {
  focusInstructions,
  latestOpenItems,
  refreshAsk,
  STALE_MS,
  type FocusSource,
  type ShownItems,
} from "./companion-focus";
import { useCompanion } from "./companion-store";

/** The folder a new focus thread works in: the folder of the thread the companion talks to. */
export const focusFolder = (thread: Pick<Thread, "checkout"> | undefined): string | undefined =>
  thread === undefined ? undefined : (thread.checkout.repoRoot ?? thread.checkout.path);

export interface FocusThread {
  readonly source: FocusSource;
  /** The focus's thread, once it has one that is still there. */
  readonly threadId: ThreadId | undefined;
  /** A refresh or the first read is under way. */
  readonly busy: boolean;
  readonly error: string | undefined;
  /** Reads the open items again, starting the focus's thread with its instructions first. */
  refresh(): void;
}

/** The open items the focus's thread showed last, and when they were read. */
export function useFocusItems(threadId: ThreadId): {
  readonly items: ShownItems | undefined;
  readonly readAt: number | undefined;
  /** The thread's messages have loaded, so no items means none were shown. */
  readonly loaded: boolean;
} {
  const messages = useThreadFeed(threadId, (s) => s.messages);
  const loaded = useThreadFeed(threadId, (s) => s.phase !== "loading");
  return useMemo(() => {
    const items = latestOpenItems(messages);
    const at = messages.find((m) => m.id === items?.messageId)?.metadata?.createdAt;
    return { items, readAt: at, loaded };
  }, [messages, loaded]);
}

/** Nothing shown yet, or what is shown was read longer ago than `STALE_MS`. */
export const isStale = (
  shown: { readonly items: ShownItems | undefined; readonly readAt: number | undefined },
  now: number,
): boolean =>
  shown.items === undefined || (shown.readAt !== undefined && now - shown.readAt >= STALE_MS);

/**
 * The active focus's thread and its latest open items. Its first message is the standing
 * instructions with a first refresh; later refreshes are one short line each. The thread is an
 * ordinary one in the default permission mode, so any tool the agent's own settings don't allow
 * asks the person through Gram's approval card.
 */
export function useFocusThread(
  source: FocusSource | undefined,
  home: Pick<Thread, "checkout"> | undefined,
): FocusThread | undefined {
  const api = useApi();
  const saveFocus = useCompanion((s) => s.saveFocus);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const known = useThreadsStore((s) =>
    source?.threadId === undefined ? undefined : s.byId[source.threadId],
  );
  const threadId = known === undefined ? undefined : source?.threadId;
  const running = known?.status === "running" || known?.status === "starting";
  const busy = starting || running;

  const refresh = useCallback(() => {
    if (source === undefined || busy) return;
    setError(undefined);
    if (threadId !== undefined) {
      void api.send(threadId, { text: refreshAsk(source) }).catch((cause: unknown) => {
        console.error("companion: focus refresh", cause);
        setError("Couldn't ask for a refresh.");
      });
      return;
    }
    const folder = focusFolder(home);
    if (folder === undefined) {
      setError("Open a thread or workspace first, so the focus has a folder to work in.");
      return;
    }
    setStarting(true);
    void api
      .createThread({
        projectRoot: folder,
        checkout: { kind: "current" },
        mode: "default",
        title: `Focus · ${source.name}`,
        input: { text: `${focusInstructions(source)}\n\n${refreshAsk(source)}` },
      })
      .then(
        (thread) => saveFocus({ ...source, threadId: thread.id }),
        (cause: unknown) => {
          console.error("companion: focus start", cause);
          setError("Couldn't start the focus's thread.");
        },
      )
      .finally(() => setStarting(false));
  }, [api, busy, home, saveFocus, source, threadId]);

  if (source === undefined) return undefined;
  return { source, threadId, busy, error, refresh };
}
