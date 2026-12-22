import {
  COMPANION_ALL_WORKSPACES,
  COMPANION_MAX_HEIGHT,
  COMPANION_MAX_WIDTH,
  type CompanionLookMode,
  type ThreadId,
} from "@gram/contracts";
import { Check, Plus, X } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { FormError } from "@/components/form-error";
import { useLayoutSync, useSubscription } from "@/lib/effects";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { LOOK_OPTIONS } from "@/settings/companion-awareness-section";
import { useSaveSettings } from "@/settings/use-save-settings";
import { useWorkspaces } from "@/orchestration/use-orchestration";

import { GlobalKeysField } from "./companion-keys";
import { QuietControls } from "./companion-quiet";
import { PEBBLE, WINDOW_GLASS_ALPHA } from "./companion-skin";
import { BACKDROP_RANGE, useCompanion } from "./companion-store";
import { focusChoice } from "./companion-focus";
import { hostedChoice, hostedName } from "./companion-hosted";
import { useHosted, useHostedTargets } from "./companion-hosted-store";
import { applyChoice, currentChoice, useCompanionScope } from "./companion-workspace";
import { desktopCompanion, leaveCompanion } from "./desktop-companion";
import { useCompanionHost } from "./companion-host";
import { WINDOW_INSET } from "./companion-window-fit";
import { SkinPicker } from "./skin-picker";
import { useSkinCalled } from "./skin-store";
import { useAwarenessSettings } from "./companion-awareness";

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

/** The page's root follows the person's glass opacity, and is marked when it is the companion's own window. */
export function useCompanionDocument(windowed: boolean): void {
  const backdrop = backdropStyle(useCompanion((s) => s.backdrop));
  const still = useCompanion((s) => !s.animations);
  useLayoutSync(() => {
    if (!still) return undefined;
    const root = document.documentElement;
    root.dataset["companionStill"] = "";
    return () => {
      delete root.dataset["companionStill"];
    };
  }, [still]);
  useLayoutSync(() => {
    if (backdrop === undefined) return undefined;
    const root = document.documentElement;
    root.style.setProperty("--companion-backdrop", backdrop);
    return () => root.style.removeProperty("--companion-backdrop");
  }, [backdrop]);

  useLayoutSync(() => {
    if (!windowed) return undefined;
    const root = document.documentElement;
    root.dataset["companionWindow"] = "";
    root.style.setProperty("--companion-room", `${COMPANION_MAX_WIDTH - 2 * WINDOW_INSET}px`);
    root.style.setProperty(
      "--companion-room-height",
      `${COMPANION_MAX_HEIGHT - 2 * WINDOW_INSET}px`,
    );
    return () => {
      delete root.dataset["companionWindow"];
      root.style.removeProperty("--companion-room");
      root.style.removeProperty("--companion-room-height");
    };
  }, [windowed]);
}

const AddFocus = lazy(() => import("./companion-focus-add"));

function LookPicker() {
  const skin = useCompanion((s) => s.skin);
  const setSkin = useCompanion((s) => s.setSkin);
  const hosted = useCompanion((s) => s.hosted);
  const figure = useHosted((s) =>
    hosted === undefined ? undefined : s.seen[hostedChoice(hosted)]?.view?.figure,
  );
  const worn = useSkinCalled(figure);
  return (
    <div className="flex flex-col gap-1.5 text-meta">
      <span>Look</span>
      {hosted !== undefined && worn !== undefined ? (
        <span data-testid="companion-hosted-look" className="text-muted-foreground">
          {worn.name}, as set on {hosted.server}.
        </span>
      ) : (
        <SkinPicker value={skin} onChange={setSkin} compact />
      )}
    </div>
  );
}

function WorkspacePicker() {
  const workspaces = useWorkspaces();
  const focuses = useCompanion((s) => s.focuses);
  const current = currentChoice(
    useCompanionScope(),
    useCompanion((s) => s.focus),
    useCompanion((s) => s.hosted),
  );
  const hosted = useHostedTargets();
  const setHosted = useCompanion((s) => s.setHosted);
  const setWorkspace = useCompanion((s) => s.setWorkspace);
  const setAll = useCompanion((s) => s.setAll);
  const setFocus = useCompanion((s) => s.setFocus);
  const removeFocus = useCompanion((s) => s.removeFocus);
  const [adding, setAdding] = useState(false);
  const pick = (id: string) =>
    applyChoice(
      id,
      { workspaces, focuses, hosted },
      { focus: setFocus, all: setAll, workspace: setWorkspace, hosted: setHosted },
    );
  const local =
    workspaces.length < 2 && hosted.length === 0
      ? []
      : [
          {
            id: COMPANION_ALL_WORKSPACES,
            name: "All workspaces",
            orchestrator: undefined,
            lone: false,
          },
          ...workspaces.map(({ workspace }) => ({
            id: workspace.id as string,
            name: workspace.name,
            orchestrator: workspace.orchestratorThreadId,
            lone: workspace.orchestratorThreadId === undefined,
          })),
        ];
  const choices = [
    ...hosted.map((each) => ({
      id: hostedChoice(each),
      name: hostedName(each),
      orchestrator: undefined,
      lone: false,
    })),
    ...local,
  ];
  return (
    <div className="flex flex-col gap-1 text-meta">
      <span id="companion-workspace-label">Talks to</span>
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
              onClick={() => pick(choice.id)}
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
        <span className="px-1.5 pt-1 text-subtle">Focus</span>
        {focuses.map((focus) => {
          const id = focusChoice(focus.id);
          const on = id === current;
          return (
            <div key={id} className="group flex items-center">
              <button
                type="button"
                role="radio"
                aria-checked={on}
                data-testid="companion-workspace"
                data-workspace-id={id}
                onClick={() => (on ? setAll() : pick(id))}
                className={cn(
                  "flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded-xs px-1.5 text-left hover:bg-surface-2",
                  on && "font-medium",
                )}
              >
                <Check
                  aria-hidden
                  className={cn("size-icon-chip shrink-0", on ? "text-primary" : "invisible")}
                />
                <span className="min-w-0 flex-1 truncate">{focus.name}</span>
                <span className="shrink-0 text-subtle">read-only</span>
              </button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={`Remove the ${focus.name} focus`}
                data-testid="companion-focus-remove"
                className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                onClick={() => removeFocus(focus.id)}
              >
                <X aria-hidden />
              </Button>
            </div>
          );
        })}
        {adding ? (
          <Suspense>
            <AddFocus onDone={() => setAdding(false)} />
          </Suspense>
        ) : (
          <button
            type="button"
            data-testid="companion-focus-add"
            onClick={() => setAdding(true)}
            className="flex min-h-7 items-center gap-2 rounded-xs px-1.5 text-left text-muted-foreground hover:bg-surface-2"
          >
            <Plus aria-hidden className="size-icon-chip shrink-0" />
            Focus on a connected tool…
          </button>
        )}
      </div>
    </div>
  );
}

function AwarenessSettings() {
  const { ambient, look } = useAwarenessSettings();
  const saveSettings = useSaveSettings();
  const [issue, setIssue] = useState<string>();
  const save = (companion: { ambient?: boolean; look?: CompanionLookMode }) => {
    setIssue(undefined);
    void saveSettings({ companion }).catch((error: unknown) =>
      setIssue(errorMessage(error) || "Couldn't save that."),
    );
  };
  return (
    <div
      data-testid="companion-awareness"
      className="flex flex-col gap-2 border-t border-edge pt-2 text-meta"
    >
      <span className="font-semibold text-muted-foreground">Awareness</span>
      <label className="flex items-center justify-between gap-2">
        <span>Send what I&apos;m in</span>
        <Switch
          data-testid="companion-ambient"
          checked={ambient}
          onCheckedChange={(next) => save({ ambient: next })}
        />
      </label>
      <div className="flex items-center justify-between gap-2">
        <span id="companion-look-label">Look at this</span>
        <div
          role="radiogroup"
          aria-labelledby="companion-look-label"
          className="flex rounded-md border border-edge p-0.5"
        >
          {LOOK_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={look === option.value}
              data-testid="companion-look-mode"
              data-mode={option.value}
              onClick={() => save({ look: option.value })}
              className={cn(
                "rounded-xs px-2 py-0.5 text-muted-foreground hover:bg-surface-2",
                look === option.value && "bg-surface-2 font-medium text-foreground",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
      {issue !== undefined && <FormError message={issue} />}
      <span className="text-subtle">Hidden apps are in Settings → Agents.</span>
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
  const animations = useCompanion((s) => s.animations);
  const setAnimations = useCompanion((s) => s.setAnimations);
  const dedicated = useCompanion((s) => s.dedicated);
  const setDedicated = useCompanion((s) => s.setDedicated);
  const shown = backdrop ?? defaultBackdrop(windowed);
  const percent = Math.round(shown * 100);

  const host = useCompanionHost();
  useSubscription(() => {
    if (host === "overlay") return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, host]);

  return (
    <section
      data-testid="companion-customize"
      aria-label="Customize the companion"
      className="companion-glass companion-customize flex w-72 flex-col"
    >
      <div
        data-testid="companion-customize-body"
        className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain p-3"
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
        {windowed && <GlobalKeysField />}
        <LookPicker />
        <label className="flex items-center justify-between gap-2 text-meta">
          <span>Animations</span>
          <Switch
            data-testid="companion-animations"
            checked={animations}
            onCheckedChange={setAnimations}
          />
        </label>
        {host !== "window" && (
          <label className="flex items-center justify-between gap-2 text-meta">
            <span>Hide the app behind it</span>
            <Switch
              data-testid="companion-dedicated"
              checked={dedicated}
              onCheckedChange={setDedicated}
            />
          </label>
        )}
        <AwarenessSettings />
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
                      result === "afterTurn"
                        ? "afterTurn"
                        : result === "noSession"
                          ? "none"
                          : "now",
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
      </div>
    </section>
  );
}
