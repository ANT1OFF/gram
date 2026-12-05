import { CircleAlert, Info } from "lucide-react";
import { useRef, type Ref } from "react";

import { Button } from "@/components/ui/button";
import { useExternalSync } from "@/lib/effects";
import { cn } from "@/lib/utils";

import { runNoticeAction, type ShownThreadNotice } from "./thread-notice";

const announced = new WeakSet<ShownThreadNotice>();

/**
 * The bar itself. Its words are announced through a status region of their own, filled after it
 * mounts so the region exists first; a view opened again on a notice already said stays quiet.
 */
export function NoticeBar({
  ref,
  notice,
  onDismiss,
}: {
  ref: Ref<HTMLDivElement>;
  notice: ShownThreadNotice;
  onDismiss: () => void;
}) {
  const live = useRef<HTMLParagraphElement>(null);
  useExternalSync(() => {
    const region = live.current;
    if (region === null) return;
    const words = [notice.text, notice.detail].filter(Boolean).join(" ");
    region.setAttribute("aria-live", announced.has(notice) ? "off" : "polite");
    announced.add(notice);
    if (region.textContent !== words) region.textContent = words;
  }, [notice]);
  const attention = notice.tone === "needs-attention";
  const Glyph = attention ? CircleAlert : Info;
  return (
    <div
      ref={ref}
      data-testid="host-thread-notice"
      data-tone={notice.tone}
      className={cn(
        "flex shrink-0 flex-wrap items-start gap-x-3 gap-y-1.5 border-b bg-card px-4 py-2 text-reading text-card-foreground",
        attention ? "border-warning/50" : "border-edge",
      )}
    >
      <div className="flex min-w-0 flex-1 basis-56 items-start gap-2.5">
        <Glyph
          aria-hidden
          className={cn(
            "mt-0.5 size-icon-row shrink-0",
            attention ? "text-warning" : "text-muted-foreground",
          )}
        />
        <div aria-hidden className="min-w-0 flex-1">
          <p className="wrap-anywhere">{notice.text}</p>
          {notice.detail !== undefined && (
            <p className="text-meta wrap-anywhere text-muted-foreground">{notice.detail}</p>
          )}
        </div>
        <p ref={live} role="status" className="sr-only" />
      </div>
      {(notice.action !== undefined || notice.dismissible) && (
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {notice.action !== undefined && (
            <Button size="sm" variant="outline" onClick={() => runNoticeAction(notice)}>
              {notice.action.label}
            </Button>
          )}
          {notice.dismissible && (
            <Button size="sm" variant="ghost" onClick={onDismiss}>
              Dismiss
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
