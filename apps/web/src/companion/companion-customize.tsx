import { COMPANION_ALL_WORKSPACES, type ThreadId } from "@gram/contracts";
import { Check } from "lucide-react";
import { useState } from "react";

import { useApi } from "@/api/context";
import { useSubscription } from "@/lib/effects";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useWorkspaces } from "@/orchestration/use-orchestration";

import { QuietControls } from "./companion-quiet";
import { PEBBLE, WINDOW_GLASS_ALPHA } from "./companion-skin";
import { BACKDROP_RANGE, useCompanion } from "./companion-store";
import { currentChoice, useCompanionScope } from "./companion-workspace";
import { desktopCompanion, leaveCompanion } from "./desktop-companion";
import { SkinPicker } from "./skin-picker";

const RECONNECT_WORDS = {
  idle: "Connected tools gone quiet?",
  busy: "Reconnecting…",
  now: "Reconnected",
  afterTurn: "Reconnects after this turn",
  none: "No session to reconnect yet",
  failed: "Couldn't reconnect",
} as const;

/** The glass's opacity when the person hasn't picked one: stronger in its own window, over the desktop. */
export const defaultBackdrop = (windowed: boolean): number =>
  windowed ? WINDOW_GLASS_ALPHA : PEBBLE.glass.alpha;

/** The custom property the glass reads the person's opacity from, or nothing to keep the skin's. */
export const backdropStyle = (backdrop: number | undefined): string | undefined =>
  backdrop === undefined ? undefined : `${Math.round(backdrop * 100)}%`;

function WorkspacePicker() {
  const workspaces = useWorkspaces();
  const current = currentChoice(useCompanionScope());
  const setWorkspace = useCompanion((s) => s.setWorkspace);
  const setAll = useCompanion((s) => s.setAll);
  if (workspaces.length < 2) return null;
  const choices = [
    { id: COMPANION_ALL_WORKSPACES, name: "All workspaces", orchestrator: undefined, lone: false },
    ...workspaces.map(({ workspace }) => ({
      id: workspace.id as string,
      name: workspace.name,
      orchestrator: workspace.orchestratorThreadId,
      lone: workspace.orchestratorThreadId === undefined,
    })),
  ];
  return (
    <div className="flex flex-col gap-1 text-meta">
      <span id="companion-workspace-label">Workspace</span>
      <div
        role="radiogroup"
        aria-labelledby="companion-workspace-label"
        className="flex max-h-44 flex-col overflow-y-auto"
      >
        {choices.map((choice) => {
          const on = choice.id === current;
          return (
            <button
              key={choice.id}
              type="button"
              role="radio"
              aria-checked={on}
              data-testid="companion-workspace"
              data-workspace-id={choice.id}
              data-orchestrator-id={choice.orchestrator}
              onClick={() =>
                choice.id === COMPANION_ALL_WORKSPACES ? setAll() : setWorkspace(choice.id)
              }
              className={cn(
                "flex min-h-7 items-center gap-2 rounded-xs px-1.5 text-left hover:bg-surface-2",
                on && "font-medium",
              )}
            >
              <Check
                aria-hidden
                className={cn("size-icon-chip shrink-0", on ? "text-primary" : "invisible")}
              />
              <span className="min-w-0 flex-1 truncate">{choice.name}</span>
              {choice.lone && <span className="shrink-0 text-subtle">no orchestrator</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The small popover a right-click on the icon opens: how see-through the glass is, applied as it
 * is dragged and kept, the look to wear (customizing one is in the title bar button's setup), and
 * putting sized surfaces back to fitting their content.
 */
export function Customize({
  windowed,
  threadId,
  waiting = 0,
}: {
  windowed: boolean;
  /** Urgent items waiting for the quiet to end. */
  waiting?: number;
  /** The thread it talks to, whose session "Reconnect tools" opens again. */
  threadId?: ThreadId | undefined;
}) {
  const api = useApi();
  const [reconnect, setReconnect] = useState<keyof typeof RECONNECT_WORDS>("idle");
  const backdrop = useCompanion((s) => s.backdrop);
  const setBackdrop = useCompanion((s) => s.setBackdrop);
  const sized = useCompanion((s) => Object.keys(s.sizes).length > 0);
  const resetSizes = useCompanion((s) => s.resetSizes);
  const close = useCompanion((s) => s.setCustomizing);
  const skin = useCompanion((s) => s.skin);
  const setSkin = useCompanion((s) => s.setSkin);
  const shown = backdrop ?? defaultBackdrop(windowed);
  const percent = Math.round(shown * 100);

  useSubscription(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  return (
    <section
      data-testid="companion-customize"
      aria-label="Customize the companion"
      className="companion-glass companion-customize flex w-60 flex-col gap-3 p-3"
    >
      <QuietControls waiting={waiting} />
      <h2 className="border-t border-edge pt-2 text-meta font-semibold text-muted-foreground">
        Customize
      </h2>
      <label className="flex flex-col gap-1.5 text-meta">
        <span className="flex items-baseline justify-between gap-2">
          <span>Background</span>
          <span className="font-mono text-subtle tabular-nums">{percent}%</span>
        </span>
        <input
          type="range"
          data-testid="companion-backdrop"
          min={BACKDROP_RANGE.min}
          max={BACKDROP_RANGE.max}
          step={0.01}
          value={shown}
          aria-valuetext={`${percent} %`}
          onChange={(event) => setBackdrop(Number(event.target.value))}
          className="w-full accent-primary"
        />
      </label>
      <WorkspacePicker />
      <div className="flex flex-col gap-1.5 text-meta">
        <span>Look</span>
        <SkinPicker value={skin} onChange={setSkin} compact />
      </div>
      {threadId !== undefined && (
        <div className="flex items-center justify-between gap-2 text-meta">
          <span className="min-w-0 text-muted-foreground">{RECONNECT_WORDS[reconnect]}</span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="companion-reconnect"
            disabled={reconnect === "busy"}
            onClick={() => {
              setReconnect("busy");
              void api.restartSession(threadId, "afterTurn").then(
                (result) =>
                  setReconnect(
                    result === "afterTurn" ? "afterTurn" : result === "noSession" ? "none" : "now",
                  ),
                (error: unknown) => {
                  console.error("companion: reconnect", error);
                  setReconnect("failed");
                },
              );
            }}
          >
            Reconnect tools
          </Button>
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-1">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          data-testid="companion-reset-backdrop"
          disabled={backdrop === undefined}
          onClick={() => setBackdrop(undefined)}
        >
          Default background
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          data-testid="companion-reset-size"
          disabled={!sized}
          onClick={resetSizes}
        >
          Reset size
        </Button>
      </div>
      {windowed && (
        <div className="flex justify-between gap-1 border-t border-edge pt-2">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            data-testid="companion-open-gram"
            onClick={() => leaveCompanion()}
          >
            Open Gram
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            data-testid="companion-close"
            onClick={() => void desktopCompanion()?.close()}
          >
            Close companion
          </Button>
        </div>
      )}
    </section>
  );
}
