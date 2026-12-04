import { create } from "zustand";

import type { ShellThreadNotice, ShellThreadNoticeTone } from "./contract";

/** A host's notice as Gram draws it: plain, bounded text, and only what the contract allows. */
export interface ShownThreadNotice {
  readonly text: string;
  readonly detail: string | undefined;
  readonly tone: ShellThreadNoticeTone;
  readonly action: { readonly label: string; readonly run: () => void } | undefined;
  readonly dismissible: boolean;
  readonly onDismiss: (() => void) | undefined;
}

export const NOTICE_TEXT_MAX = 200;
export const NOTICE_DETAIL_MAX = 300;
export const NOTICE_LABEL_MAX = 40;

const UNSHOWN = /[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/**
 * `value` as one line of plain text: control and direction-override characters out, runs of space
 * as one, and cut to `max` characters with an ellipsis.
 */
export const plainLine = (value: unknown, max: number): string => {
  const line = (typeof value === "string" ? value : "")
    .replace(UNSHOWN, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(line);
  return chars.length <= max
    ? line
    : `${chars
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
};

/** What Gram draws of `notice`, or undefined when it has no text to show. */
export const shownNotice = (notice: ShellThreadNotice): ShownThreadNotice | undefined => {
  const text = plainLine(notice.text, NOTICE_TEXT_MAX);
  if (text === "") return undefined;
  const detail = plainLine(notice.detail, NOTICE_DETAIL_MAX);
  const label = plainLine(notice.action?.label, NOTICE_LABEL_MAX);
  const run = notice.action?.run;
  return {
    text,
    detail: detail === "" ? undefined : detail,
    tone: notice.tone === "needs-attention" ? "needs-attention" : "info",
    action: label !== "" && typeof run === "function" ? { label, run } : undefined,
    dismissible: notice.dismissible === true,
    onDismiss: typeof notice.onDismiss === "function" ? notice.onDismiss : undefined,
  };
};

/** Each thread's notice from the embedding app, set only through the mount's handle. */
export const useThreadNotices = create<{
  readonly byThread: ReadonlyMap<string, ShownThreadNotice>;
}>()(() => ({ byThread: new Map() }));

export const clearThreadNotice = (threadId: string): void => {
  const { byThread } = useThreadNotices.getState();
  if (!byThread.has(threadId)) return;
  const next = new Map(byThread);
  next.delete(threadId);
  useThreadNotices.setState({ byThread: next });
};

export const setThreadNotice = (threadId: string, notice: ShellThreadNotice): void => {
  const shown = shownNotice(notice);
  if (shown === undefined) return clearThreadNotice(threadId);
  useThreadNotices.setState((s) => ({ byThread: new Map(s.byThread).set(threadId, shown) }));
};

export const clearThreadNotices = (): void => useThreadNotices.setState({ byThread: new Map() });

/** The person dismissed `notice`: it goes, and the embedding app hears of it. */
export const dismissThreadNotice = (threadId: string, notice: ShownThreadNotice): void => {
  if (useThreadNotices.getState().byThread.get(threadId) !== notice) return;
  clearThreadNotice(threadId);
  try {
    notice.onDismiss?.();
  } catch (error) {
    console.error("gram: a thread notice's onDismiss threw", error);
  }
};

export const runNoticeAction = (notice: ShownThreadNotice): void => {
  try {
    notice.action?.run();
  } catch (error) {
    console.error("gram: a thread notice's action threw", error);
  }
};
