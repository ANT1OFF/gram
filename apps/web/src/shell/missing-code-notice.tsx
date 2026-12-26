import { CircleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useMissingCode, watchCodeLoads, type MissingCode } from "@/lib/code-loads";
import { useMountEffect } from "@/lib/effects";

const WORDS: Record<MissingCode, string> = {
  updated: "There is a newer version, and part of this page couldn't load. Reload to get it back.",
  unloaded: "Part of this page couldn't load. Reload to try again.",
};

/**
 * Says that a part of the app is missing because its file didn't load, and offers the reload that
 * brings it back. Never reloads by itself: files attached to a message not sent yet would be lost.
 * It goes when a later try works. Its status region is there before the words, so they are read out.
 */
export function MissingCodeNotice() {
  useMountEffect(watchCodeLoads);
  const missing = useMissingCode((s) => s.missing);
  return (
    <>
      <p role="status" className="sr-only">
        {missing === undefined ? "" : WORDS[missing]}
      </p>
      {missing !== undefined && (
        <aside
          aria-label="Part of this page is missing"
          data-testid="missing-code-notice"
          className="flex shrink-0 flex-wrap items-center gap-3 border-b border-warning/50 bg-card px-4 py-2 text-reading text-card-foreground"
        >
          <CircleAlert aria-hidden className="size-icon-row shrink-0 text-warning" />
          <p className="min-w-0 flex-1 basis-48">{WORDS[missing]}</p>
          <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </aside>
      )}
    </>
  );
}
