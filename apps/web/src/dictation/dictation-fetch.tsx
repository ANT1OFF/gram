import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { FAILURE_TITLES, formatSize } from "@/settings/voice-input-model";

import { fetchRunning, type SpeechFetch } from "./fetch-state";

const fetchText = (fetch: SpeechFetch): string => {
  if (fetch.stage === "ready") return "The speech model is ready: dictate with the mic.";
  const what =
    fetch.stage === "model"
      ? "Fetching the speech model for dictation"
      : "Dictation works now, Live until the Accurate models arrive";
  const { progress } = fetch;
  switch (progress.kind) {
    case "downloading":
      return `${what}: ${formatSize(progress.receivedBytes)} of ${formatSize(progress.totalBytes)}`;
    case "absent":
      return `${what}: stopped before it began. The mic starts it again.`;
    case "verifying":
      return `${what}: checking it`;
    case "paused":
      return `${what}: stopped at ${formatSize(progress.receivedBytes)} of ${formatSize(progress.totalBytes)}. The mic goes on from there.`;
    case "failed":
      return `${FAILURE_TITLES[progress.reason]}. ${progress.message} The mic tries again.`;
    case "busy":
      return `${what}: not yet. ${progress.message} The mic tries again.`;
  }
};

/** The first use's fetch row under the composer: how far the models have got, with Stop. */
export default function DictationFetch({
  fetch,
  onStop,
}: {
  fetch: SpeechFetch | undefined;
  onStop: () => void;
}) {
  if (fetch === undefined) return null;
  const failed = fetch.stage !== "ready" && fetch.progress.kind === "failed";
  const running = fetchRunning(fetch);
  return (
    <div
      role={failed ? "alert" : "status"}
      data-testid="dictation-fetch"
      data-stage={fetch.stage}
      className={cn(
        "flex items-baseline gap-2 px-4 pb-2 text-meta",
        failed ? "text-warning-text" : "text-muted-foreground",
      )}
    >
      <span className="min-w-0 flex-1">{fetchText(fetch)}</span>
      <Button size="sm" variant="ghost" onClick={onStop}>
        {running ? "Stop" : "Dismiss"}
      </Button>
    </div>
  );
}
