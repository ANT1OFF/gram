import { ThreadId } from "@gram/contracts";
import * as Schema from "effect/Schema";
import { create } from "zustand";

import { serverBase } from "@/api/server-base";
import { useThreadsStore, type ThreadsState } from "@/stores/threads";

/** What the composer holds for one thread: the words being typed, where the caret was, a failed send. */
export interface CompanionDraft {
  readonly text: string;
  /** The selection the box had, so it comes back where it was. */
  readonly caret?: { readonly start: number; readonly end: number } | undefined;
  /** Why the last send didn't go, or where Gram kept it, until the next send or until it is put away. */
  readonly note?: string | undefined;
  /**
   * The words of sends that failed after more was typed, oldest first: kept apart from the box, so a
   * retry never sends newer words and newer words never overwrite them.
   */
  readonly failed?: string | undefined;
  /** The thread's `createdAt` when this was written: a thread made again under its id starts empty. */
  readonly life?: number | undefined;
}

const EMPTY: CompanionDraft = { text: "" };

const SEP = "␟";

interface DraftsState {
  readonly drafts: Readonly<Record<string, CompanionDraft>>;
  readonly put: (key: string, draft: Partial<CompanionDraft>) => void;
}

/**
 * The key a draft is kept under: the server this window talks to (the account) and the thread. A
 * draft never moves to another thread, and another account's never shows.
 */
export const draftKey = (threadId: ThreadId, base: string = serverBase()): string =>
  `${base}${SEP}${threadId}`;

const baseOf = (key: string): string => key.slice(0, key.lastIndexOf(SEP));

const isThreadId = Schema.is(ThreadId);

const threadOf = (key: string): string => key.slice(key.lastIndexOf(SEP) + SEP.length);

const threadIn = (byId: ThreadsState["byId"], threadId: string) =>
  isThreadId(threadId) ? byId[threadId]?.thread : undefined;

/** The `createdAt` of the thread under `threadId` now, if this window knows it. */
export const threadLife = (threadId: string): number | undefined =>
  threadIn(useThreadsStore.getState().byId, threadId)?.createdAt;

const lapsed = (kept: number | undefined, now: number | undefined): boolean =>
  kept !== undefined && now !== undefined && kept !== now;

const empty = (draft: CompanionDraft): boolean =>
  draft.text === "" && draft.failed === undefined && draft.note === undefined;

/**
 * The companion's drafts, above the panel that types them, so they outlive it: answering an
 * approval, a sheet, collapsing the chat, another target and back. In memory only: never written to
 * storage, never relayed to another window, gone when the window closes, and dropped once their
 * thread is gone, made again, or belongs to another server.
 */
export const useCompanionDrafts = create<DraftsState>()((set) => ({
  drafts: {},
  put: (key, draft) =>
    set((s) => {
      const base = serverBase();
      if (baseOf(key) !== base) return s;
      const life = threadLife(threadOf(key));
      const before = s.drafts[key];
      const kept = before === undefined || lapsed(before.life, life) ? EMPTY : before;
      const next: CompanionDraft = { ...kept, ...draft, life: life ?? kept.life };
      const rest = Object.fromEntries(
        Object.entries(s.drafts).filter(([each]) => each !== key && baseOf(each) === base),
      );
      return { drafts: empty(next) ? rest : { ...rest, [key]: next } };
    }),
}));

/**
 * Drops what no longer belongs to this window's threads: another server's drafts, and those whose
 * thread is gone or was made again under its id. Runs on every new list of threads.
 */
export const pruneDrafts = (threads: Pick<ThreadsState, "ready" | "byId">): void =>
  useCompanionDrafts.setState((s) => {
    const base = serverBase();
    const kept = Object.entries(s.drafts).filter(([key, draft]) => {
      if (baseOf(key) !== base) return false;
      if (!threads.ready) return true;
      const thread = threadIn(threads.byId, threadOf(key));
      return thread !== undefined && !lapsed(draft.life, thread.createdAt);
    });
    return kept.length === Object.keys(s.drafts).length ? s : { drafts: Object.fromEntries(kept) };
  });

useThreadsStore.subscribe((now, before) => {
  if (now.byId !== before.byId || now.ready !== before.ready) pruneDrafts(now);
});

/** The draft kept under `key`, or an empty one. */
export const draftOf = (key: string): CompanionDraft =>
  useCompanionDrafts.getState().drafts[key] ?? EMPTY;

/** The draft kept under `key`, followed. */
export const useDraft = (key: string): CompanionDraft =>
  useCompanionDrafts((s) => s.drafts[key] ?? EMPTY);

/**
 * Whether `key`'s thread is still the one a send went to: this window's server, and the thread there
 * with the `createdAt` it had (`life`). What a failed send gives back goes nowhere else.
 */
export const stillThere = (key: string, life: number | undefined): boolean => {
  if (baseOf(key) !== serverBase()) return false;
  const now = threadLife(threadOf(key));
  if (now === undefined && useThreadsStore.getState().ready) return false;
  return !lapsed(life, now);
};

/**
 * A send to `key`'s thread failed: its words come back into the box when it is empty and nothing
 * else failed, and otherwise join the failed words waiting beside it, so no failure overwrites
 * another. Never sent again by itself. `life` is the thread's `createdAt` when it was sent: a
 * failure that comes back after the thread is gone, was made again, or the server changed is
 * dropped rather than shown to whoever is there now.
 */
export const failSend = (
  key: string,
  text: string,
  reason: string,
  life: number | undefined,
): void => {
  if (!stillThere(key, life)) return;
  const note = `Not sent: ${reason}`;
  const { put } = useCompanionDrafts.getState();
  const before = draftOf(key);
  if (text.trim() === "") put(key, { note });
  else if (before.text.trim() === "" && before.failed === undefined)
    put(key, { text, caret: undefined, note, failed: undefined });
  else put(key, { failed: before.failed === undefined ? text : `${before.failed}\n${text}`, note });
};

/**
 * Gram kept what a failed steer carried (`isKept`): nothing comes back into the box, only `reason`,
 * which says where it is, unless an earlier failure's note is still showing.
 */
export const noteKept = (key: string, reason: string, life: number | undefined): void => {
  if (stillThere(key, life) && draftOf(key).failed === undefined)
    useCompanionDrafts.getState().put(key, { note: reason });
};

/** Brings failed sends' words back into the box, after what is there: nothing is lost. */
export const restoreFailed = (key: string): void => {
  const { text, failed } = draftOf(key);
  if (failed === undefined) return;
  useCompanionDrafts.getState().put(key, {
    text: text.trim() === "" ? failed : `${text.trimEnd()}\n${failed}`,
    caret: undefined,
    failed: undefined,
    note: undefined,
  });
};
