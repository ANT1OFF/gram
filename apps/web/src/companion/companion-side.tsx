import { ThreadId, type ComputerScreenState, type ComputerViewEvent } from "@gram/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";

import { useApi } from "@/api/context";
import type { Api } from "@/api/types";
import { Button } from "@/components/ui/button";
import { useLayoutSync, useSubscription } from "@/lib/effects";
import { cn } from "@/lib/utils";
import { useServerPage, type ServerPage } from "@/panels/server-preview";
import { useServerBrowser } from "@/settings/use-diagnostics";

import { ActivityList, activityLine, useActivity } from "./companion-activity";
import { CompanionIcon } from "./companion-glyphs";
import type { CompanionTask } from "./companion-model";
import { MockSheet, usePick } from "./companion-sheet";
import { isCompanionWindow, leaveCompanion } from "./desktop-companion";
import { useCompanion, type CompanionSide, type SideTab } from "./companion-store";

type Frame = Extract<ComputerViewEvent, { type: "frame" }>;
type Status = Extract<ComputerViewEvent, { type: "screen" }>["status"];

interface Frames {
  current: { readonly jpeg: string; readonly width: number; readonly height: number } | undefined;
  listen(listener: () => void): () => void;
}

/** The agent's private screen as the companion holds it. */
export interface SharedScreen {
  readonly screen: ComputerScreenState | null;
  readonly status: Status;
  /** False while the connection to the server is being reopened. */
  readonly connected: boolean;
  /** The latest frame, outside React's state: a screen repaints many times a second. */
  readonly frames: Frames;
}

const followScreen = (
  api: Api,
  changed: (view: SharedScreen | undefined) => void,
): (() => void) => {
  const abort = new AbortController();
  const listeners = new Set<() => void>();
  const frames: Frames = {
    current: undefined,
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  let view: SharedScreen = { screen: null, status: undefined, connected: true, frames };
  const set = (next: Partial<SharedScreen>) => {
    view = { ...view, ...next };
    if (!abort.signal.aborted) changed(view);
  };
  void (async () => {
    try {
      for await (const event of api.computerViewFeed(abort.signal)) {
        if (event.type === "dropped") set({ connected: false });
        else if (event.type === "screen") {
          if (event.screen === null) frames.current = undefined;
          set({ screen: event.screen, status: event.status, connected: true });
        } else {
          frames.current = event satisfies Frame;
          if (!view.connected) set({ connected: true });
          for (const listener of Array.from(listeners)) listener();
        }
      }
    } catch {
      if (!abort.signal.aborted) changed(undefined);
    }
  })();
  return () => abort.abort();
};

/**
 * The private screen an agent uses in the background; `undefined` where the server can run none.
 * While one is up the document says so (`data-companion-sharing`), which marks the icon whether
 * or not the chat is open, and the first sight of a screen brings the panel up on it.
 */
export function useSharedScreen(): SharedScreen | undefined {
  const api = useApi();
  const [view, setView] = useState<SharedScreen>();
  useSubscription(() => followScreen(api, setView), [api]);
  const live = view?.screen != null;
  useLayoutSync(() => {
    if (!live) return undefined;
    document.documentElement.dataset["companionSharing"] = "";
    const { side, showSide, open } = useCompanion.getState();
    if (open && !side.minimised) showSide("screen");
    return () => {
      delete document.documentElement.dataset["companionSharing"];
    };
  }, [live]);
  return view;
}

/** The tabs the panel has something for, in their order. */
export const sideTabs = (
  side: Pick<CompanionSide, "mock" | "activity">,
  screen: Pick<SharedScreen, "screen" | "status"> | undefined,
  page: Pick<ServerPage, "page"> | undefined,
): readonly SideTab[] => [
  ...(screen !== undefined && (screen.screen !== null || screen.status !== undefined)
    ? (["screen"] as const)
    : []),
  ...(side.activity ? (["activity"] as const) : []),
  ...(page?.page != null ? (["preview"] as const) : []),
  ...(side.mock !== undefined ? (["mock"] as const) : []),
];

const TAB_NAME: Record<SideTab, string> = {
  screen: "Screen",
  activity: "Activity",
  preview: "Preview",
  mock: "Mock",
};

/** What the screen is doing, for the panel's status line and its chip. */
export const screenLine = (screen: Pick<SharedScreen, "screen" | "status">): string =>
  screen.screen === null
    ? screen.status?.kind === "failed"
      ? screen.status.message
      : "Starting…"
    : (screen.screen.action?.summary ?? "Waiting");

function Picture({ frames, alt }: { frames: Frames; alt: string }) {
  const image = useRef<HTMLImageElement>(null);
  useSubscription(() => {
    const draw = () => {
      const frame = frames.current;
      if (image.current !== null && frame !== undefined)
        image.current.src = `data:image/jpeg;base64,${frame.jpeg}`;
    };
    draw();
    return frames.listen(draw);
  }, [frames]);
  return (
    <img
      ref={image}
      alt={alt}
      data-testid="companion-side-frame"
      draggable={false}
      className="block aspect-[16/10] w-full bg-surface-1 object-contain"
    />
  );
}

function LiveDot() {
  return <span aria-hidden className="size-2 shrink-0 rounded-full bg-status-working" />;
}

/** Whether the panel is folded away with something to bring back, which its top-row icon shows. */
export const sideFolded = (side: Pick<CompanionSide, "minimised">, tabs: readonly SideTab[]) =>
  side.minimised && tabs.length > 0;

/**
 * The tab the folded panel comes back on: a live screen first, else the tab it was folded on, else
 * its first; `undefined` while it isn't folded.
 */
export const foldedTab = (
  side: Pick<CompanionSide, "minimised" | "tab">,
  tabs: readonly SideTab[],
  screen: Pick<SharedScreen, "screen"> | undefined,
): SideTab | undefined => {
  if (!sideFolded(side, tabs)) return undefined;
  if (screen?.screen != null && tabs.includes("screen")) return "screen";
  return side.tab !== undefined && tabs.includes(side.tab) ? side.tab : tabs[0];
};

/** Whether the panel is up with an Activity tab in it, so nothing else needs to offer Activity. */
export const activityInPanel = (
  side: Pick<CompanionSide, "minimised" | "tab">,
  tabs: readonly SideTab[],
): boolean => !side.minimised && side.tab !== undefined && tabs.includes("activity");

/**
 * The top-row icon the panel folds to. Its mark says a screen is still live while the panel is
 * away, and it brings the panel back. A panel folded on Activity comes back by the top row's own
 * Activity icon instead, so there is one "Show activity", never two.
 */
export function SideChip({ tabs, screen }: SideView) {
  const side = useCompanion((s) => s.side);
  const showSide = useCompanion((s) => s.showSide);
  const tab = foldedTab(side, tabs, screen);
  if (tab === undefined || tab === "activity") return null;
  const live = screen?.screen != null;
  return (
    <CompanionIcon
      kind="panel"
      label={`Show ${live ? "Screen · live" : TAB_NAME[tab]}`}
      mark={live ? "new" : undefined}
      live={live}
      testId="companion-side-chip"
      onClick={() => showSide(live ? "screen" : tab)}
    />
  );
}

/**
 * The panel beside the chat: the agent's private screen, a preview server's page and a mock's
 * directions, a tab each, shown only when there is one. Minimise folds it to its chip without
 * stopping anything; Stop ends the screen and everything on it.
 */
export function SidePanel({
  tabs,
  screen,
  page,
  talkTo,
  tasks,
}: SideView & {
  /** The thread a mock's pick is sent to, and whose steps the Activity tab shows. */
  talkTo: ThreadId | undefined;
  tasks: readonly CompanionTask[];
}) {
  const api = useApi();
  const navigate = useNavigate();
  const sheet = useCompanion((s) => s.sheet);
  const onOpen = (threadId?: ThreadId) => {
    const windowed = isCompanionWindow();
    leaveCompanion(windowed ? threadId : undefined);
    if (!windowed && threadId !== undefined)
      void navigate({ to: "/t/$threadId", params: { threadId } });
  };
  const side = useCompanion((s) => s.side);
  const showSide = useCompanion((s) => s.showSide);
  const minimise = useCompanion((s) => s.minimiseSide);
  const pick = usePick();
  const [stopping, setStopping] = useState(false);
  const tab = side.tab !== undefined && tabs.includes(side.tab) ? side.tab : tabs[0];
  if (side.minimised || tab === undefined || sheet !== undefined) return null;
  const live = screen?.screen != null;
  const owner = screen?.screen?.threadId;
  const stop = () => {
    if (owner === undefined) return;
    setStopping(true);
    void api
      .computerViewStop(owner)
      .catch((error: unknown) => console.error("companion: stop screen", error))
      .finally(() => setStopping(false));
  };
  return (
    <section
      data-testid="companion-side"
      data-tab={tab}
      aria-label="Shared with the companion"
      className="companion-glass companion-side relative flex w-140 max-w-full flex-col overflow-hidden"
    >
      <header className="flex min-w-0 items-center gap-2 border-b border-edge px-2 py-1.5">
        <div role="tablist" className="flex min-w-0 flex-1 items-center gap-1">
          {tabs.map((each) => (
            <button
              key={each}
              type="button"
              role="tab"
              aria-selected={each === tab}
              onClick={() => showSide(each)}
              className={cn(
                "rounded-xs px-2 py-1 text-body text-muted-foreground hover:bg-accent",
                each === tab && "bg-accent font-semibold text-foreground",
              )}
            >
              {TAB_NAME[each]}
            </button>
          ))}
        </div>
        <Button size="xs" variant="ghost" onClick={minimise}>
          Minimise
        </Button>
        {screen !== undefined && live && (
          <Button size="xs" variant="outline" disabled={stopping} onClick={stop}>
            Stop
          </Button>
        )}
      </header>
      {tab === "screen" && screen !== undefined && (
        <>
          {live ? (
            <Picture frames={screen.frames} alt="The agent's private screen" />
          ) : (
            <p className="grid aspect-[16/10] place-items-center px-4 text-center text-meta text-muted-foreground">
              {screenLine(screen)}
            </p>
          )}
          <footer className="flex min-w-0 items-center gap-2 border-t border-edge px-3 py-1.5 text-meta text-muted-foreground">
            {live && <LiveDot />}
            <span data-testid="companion-side-status" className="min-w-0 flex-1 truncate">
              {live
                ? `Screen · live · ${screenLine(screen)}`
                : screen.status?.kind === "failed"
                  ? "Screen · not started"
                  : "Screen · starting"}
              {!screen.connected && " · reconnecting"}
            </span>
            {screen.screen !== null && (
              <span className="shrink-0 font-mono">
                {screen.screen.width} × {screen.screen.height}
              </span>
            )}
          </footer>
        </>
      )}
      {tab === "activity" && <Activity threadId={talkTo} tasks={tasks} />}
      {tab === "preview" && page?.page != null && (
        <>
          <Picture frames={page.frames} alt={page.page.title} />
          <footer className="flex min-w-0 items-center gap-2 border-t border-edge px-3 py-1.5 text-meta text-muted-foreground">
            <span className="min-w-0 flex-1 truncate font-mono">
              {page.page.url.replace(/^https?:\/\//u, "")}
            </span>
            <Button size="xs" variant="ghost" onClick={() => onOpen(side.preview)}>
              Open in Gram
            </Button>
          </footer>
        </>
      )}
      {tab === "mock" && side.mock !== undefined && (
        <>
          <div className="max-h-112 min-h-0 overflow-y-auto overscroll-contain">
            <MockSheet
              threadId={side.mock.threadId}
              directions={side.mock.mock.directions}
              meta={[
                side.mock.mock.version === undefined ? undefined : `v${side.mock.mock.version}`,
                side.mock.mock.status,
              ]}
              onPick={(name) =>
                pick(
                  talkTo,
                  `Go with the "${name}" direction of the ${side.mock?.mock.title ?? ""} mock.`,
                )
              }
            />
          </div>
          <footer className="flex min-w-0 items-center gap-2 border-t border-edge px-3 py-1.5 text-meta text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">Mock · {side.mock.mock.title}</span>
            <Button size="xs" variant="ghost" onClick={() => onOpen(side.mock?.threadId)}>
              Open in Gram
            </Button>
          </footer>
        </>
      )}
    </section>
  );
}

function Activity({
  threadId,
  tasks,
}: {
  threadId: ThreadId | undefined;
  tasks: readonly CompanionTask[];
}) {
  const steps = useActivity(threadId ?? NO_THREAD);
  const working = steps.some((step) => step.tone === "running");
  return (
    <>
      <ActivityList steps={steps} tasks={tasks} />
      <footer className="flex min-w-0 items-center gap-2 border-t border-edge px-3 py-1.5 text-meta text-muted-foreground">
        {working && <LiveDot />}
        <span data-testid="companion-side-status" className="min-w-0 flex-1 truncate">
          Activity · {activityLine(steps, tasks)}
        </span>
      </footer>
    </>
  );
}

const NO_THREAD = ThreadId.make("none");

/** What the panel and its chip are drawn from. */
export interface SideView {
  readonly tabs: readonly SideTab[];
  readonly page: ServerPage | undefined;
  readonly screen: SharedScreen | undefined;
}

/** What the panel has to show: its tabs, and the preview page where the server draws pages itself. */
export function useSideView(screen: SharedScreen | undefined): Pick<SideView, "tabs" | "page"> {
  const side = useCompanion((s) => s.side);
  const serverPages = useServerBrowser();
  const page = useServerPage(side.preview ?? NO_THREAD, serverPages && side.preview !== undefined);
  return { tabs: sideTabs(side, screen, page), page };
}

/** Says a screen is shared to a screen reader, as the icon's mark says it to the eye. */
export function SharingStatus({ screen }: { screen: SharedScreen | undefined }) {
  return screen?.screen == null ? null : (
    <span className="sr-only" role="status">
      The agent is using a private screen
    </span>
  );
}
