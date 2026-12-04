import { useRef } from "react";

import { useLayoutSync } from "@/lib/effects";
import { lazyPart } from "@/lib/lazy-part";

import { dismissThreadNotice, useThreadNotices } from "./thread-notice";

const noticeBar = lazyPart(() => import("./notice-bar"));

/**
 * The embedding app's notice on `threadId`, a bar across the top of its conversation; nothing
 * while it has none. When the bar comes, goes or changes height in a view already open, the
 * transcript scrolls by as much, so nothing under the pointer moves.
 */
export function HostThreadNotice({ threadId }: { threadId: string }) {
  const notice = useThreadNotices((s) => s.byThread.get(threadId));
  const part = noticeBar.useModule(notice !== undefined);
  const bar = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLElement | null>(null);
  const height = useRef<number | undefined>(undefined);
  useLayoutSync(() => {
    if (bar.current !== null) view.current = bar.current.parentElement;
    const next = notice === undefined || part === undefined ? 0 : (bar.current?.offsetHeight ?? 0);
    const before = height.current;
    height.current = next;
    if (before === undefined || before === next) return;
    const scroller = view.current?.querySelector<HTMLElement>("[data-transcript]");
    if (scroller) scroller.scrollTop += next - before;
  }, [notice, part]);
  if (notice === undefined || part === undefined) return null;
  return (
    <part.NoticeBar
      ref={bar}
      notice={notice}
      onDismiss={() => {
        const composer = view.current?.querySelector<HTMLElement>("textarea");
        dismissThreadNotice(threadId, notice);
        composer?.focus({ preventScroll: true });
      }}
    />
  );
}
