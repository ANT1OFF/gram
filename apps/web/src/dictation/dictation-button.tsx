import { Mic, MicOff } from "lucide-react";

import { ROUND } from "@/composer/styles";
import { withHint } from "@/keyboard/use-shortcut-hint";
import { cn } from "@/lib/utils";
import { LevelBars, Spinner, Swap } from "@/motion";
import { Hint } from "@/components/hint";

import { fetchRunning, type SpeechFetch } from "./fetch-state";
import type { DictationState } from "./session";

const IDLE = "text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";
const LIVE =
  "bg-destructive-tint text-destructive transition-colors hover:bg-destructive-tint-hover";
const FAILED = "text-warning transition-colors hover:bg-accent";

const dictationLabel = (state: DictationState): string => {
  switch (state.phase) {
    case "idle":
      return "Start dictation";
    case "starting":
      return "Starting dictation…";
    case "listening":
      return "Stop dictation";
    case "stopping":
      return "Finishing dictation…";
    case "error":
      return `Dictation stopped: ${state.message}`;
  }
};

/**
 * The composer's mic: a toggle whose state shows as its glyph and tone, never colour alone, and as
 * its label. While it listens the mic gives way to bars that follow your voice. The spinner and the
 * bars move on the app's shared clock, which the motion setting stills.
 */
export function DictationButton({
  state,
  fetch,
  hint,
  level,
  onToggle,
}: {
  state: DictationState;
  /** The speech models a first use is fetching, which the composer's fetch row shows. */
  fetch?: SpeechFetch | undefined;
  /** How loud the microphone is now, 0–1, for the bars that stand for the mic while it listens. */
  level: () => number;
  /** The shortcut, as `useShortcutHint` shows it; empty when it's turned off. */
  hint: string;
  onToggle: () => void;
}) {
  const live = state.phase === "listening" || state.phase === "stopping";
  const fetching = fetch?.stage === "model" && fetchRunning(fetch);
  const busy = state.phase === "starting" || state.phase === "stopping" || (fetching && !live);
  const label =
    fetching && state.phase === "idle" ? "Fetching the speech model…" : dictationLabel(state);
  return (
    <Hint
      label={withHint(
        state.phase === "error" ? "Start dictation" : label,
        hint === "" ? "" : `${hint}, or hold it to talk`,
      )}
      render={
        <button
          type="button"
          aria-label={state.phase === "error" ? "Start dictation" : label}
          aria-pressed={live || state.phase === "starting"}
          data-testid="dictation-button"
          data-state={fetching && state.phase === "idle" ? "fetching" : state.phase}
          className={cn(ROUND, live ? LIVE : state.phase === "error" ? FAILED : IDLE)}
          onClick={onToggle}
        />
      }
    >
      <Swap
        swapKey={
          state.phase === "error" || state.phase === "listening"
            ? state.phase
            : busy
              ? "busy"
              : "mic"
        }
      >
        {state.phase === "error" ? (
          <MicOff aria-hidden className="size-icon-bar" />
        ) : busy ? (
          <Spinner aria-hidden className="size-icon-bar" />
        ) : state.phase === "listening" ? (
          <LevelBars level={level} />
        ) : (
          <Mic aria-hidden className="size-icon-bar" />
        )}
      </Swap>
    </Hint>
  );
}
