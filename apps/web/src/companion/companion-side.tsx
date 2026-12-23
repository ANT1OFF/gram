import { ThreadId, type ComputerScreenState, type ComputerViewEvent } from "@gram/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState, type ReactNode } from "react";

import { useApi } from "@/api/context";
import type { Api } from "@/api/types";
import { Button } from "@/components/ui/button";
import { useLayoutSync, useSubscription } from "@/lib/effects";
import { useInSight } from "@/lib/use-in-sight";
import { cn } from "@/lib/utils";
import { useServerPage, type ServerPage } from "@/panels/server-preview";
import { useServerBrowser } from "@/settings/use-diagnostics";

import { ActivityList, activityLine, useActivity } from "./companion-activity";
import { CompanionIcon } from "./companion-glyphs";
import type { CompanionTask } from "./companion-model";
import { MockSheet, usePick } from "./companion-sheet";
import { isCompanionWindow, leaveCompanion } from "./desktop-companion";
import { useCompanion, type CompanionSide, type SideTab } from "./companion-store";

type Status = Extract<ComputerViewEvent, { type: "screen" }>["status"];

/** The agent's private screen as the companion holds it. */
export interface SharedScreen {
  readonly screen: ComputerScreenState | null;
  readonly status: Status;
  /** False while the connection to the server is being reopened. */
  readonly connected: boolean;
}

const followScreen = (
  api: Api,
  changed: (view: SharedScreen | undefined) => void,
): (() => void) => {
  const abort = new AbortController();
  let view: SharedScreen | undefined;
  void (async () => {
    try {
      for await (const event of api.computerViewFeed(abort.signal, false)) {
        if (abort.signal.aborted) return;
        if (event.type === "screen") {
          if (view?.screen != null && event.screen === null) {
            const { side, minimiseSide } = useCompanion.getState();
            if (side.tab === "screen" && !side.minimised) minimiseSide();
          }
          view = { screen: event.screen, status: event.status, connected: true };
        } else if (event.type === "dropped" && view !== undefined) {
          view = { ...view, connected: false };
        } else continue;
        changed(view);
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
 * or not the chat is open. Only the visible picture subscribes to frames.
 */
export function useSharedScreen(): SharedScreen | undefined {
  const api = useApi();
  const [view, setView] = useState<SharedScreen>();
  useSubscription(() => followScreen(api, setView), [api]);
  const live = view?.screen != null;
  useLayoutSync(() => {
    if (!live) return undefined;
    document.documentElement.dataset["companionSharing"] = "";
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
  preview: boolean,
): readonly SideTab[] => [
  ...(screen !== undefined && (screen.screen !== null || screen.status !== undefined)
    ? (["screen"] as const)
    : []),
  ...(side.activity ? (["activity"] as const) : []),
  ...(preview ? (["preview"] as const) : []),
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

const drawScreen = async (
  api: Api,
  owner: ThreadId,
  image: HTMLImageElement,
  signal: AbortSignal,
) => {
  let matched = false;
  try {
    for await (const event of api.computerViewFeed(signal, true)) {
      if (signal.aborted) return;
      if (event.type === "frame") {
        if (matched) image.src = `data:image/jpeg;base64,${event.jpeg}`;
      } else {
        matched = event.type === "screen" && event.screen?.threadId === owner;
        if (!matched) image.removeAttribute("src");
      }
    }
  } finally {
    if (!signal.aborted) image.removeAttribute("src");
  }
};

function VisiblePicture({ children }: { children: ReactNode }) {
  const slot = useRef<HTMLDivElement>(null);
  const visible = useInSight(slot, false);
  return (
    <div ref={slot} className="w-full empty:aspect-[16/10]">
      {visible && children}
    </div>
  );
}

function ScreenPicture({ owner }: { owner: ThreadId }) {
  const api = useApi();
  const image = useRef<HTMLImageElement>(null);
  useLayoutSync(() => {
    const node = image.current;
    if (node === null || document.hidden) return;
    const abort = new AbortController();
    void drawScreen(api, owner, node, abort.signal).catch(() => undefined);
    return () => {
      abort.abort();
      node.removeAttribute("src");
    };
  }, [api, owner]);
  return (
    <img
      ref={image}
      alt="The agent's private screen"
      data-testid="companion-side-frame"
      draggable={false}
      className="block aspect-[16/10] w-full bg-surface-1 object-contain"
    />
  );
}

function Preview({ threadId, onOpen }: { threadId: ThreadId; onOpen: () => void }) {
  const page = useServerPage(threadId, true);
  return (
    <>
      {page?.page != null ? (
        <Picture frames={page.frames} alt={page.page.title} />
      ) : (
        <p className="grid aspect-[16/10] place-items-center text-meta text-muted-foreground">
          No preview yet
        </p>
      )}
      <footer className="flex min-w-0 items-center gap-2 border-t border-edge px-3 py-1.5 text-meta text-muted-foreground">
        <span className="min-w-0 flex-1 truncate font-mono">
          {page?.page?.url.replace(/^https?:\/\//u, "")}
        </span>
        <Button size="xs" variant="ghost" onClick={onOpen}>
          Open in Gram
        </Button>
      </footer>
    </>
  );
}

function Picture({ frames, alt }: { frames: ServerPage["frames"]; alt: string }) {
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
export const sideFolded = (
  side: Pick<CompanionSide, "minimised" | "tab">,
  tabs: readonly SideTab[],
) =>
  tabs.length > 0 &&
  (side.minimised || (side.tab !== "screen" && tabs.length === 1 && tabs[0] === "screen"));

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

/** When a shared screen ends, the first remaining tab takes its place. */
export const visibleTab = (
  side: Pick<CompanionSide, "minimised" | "tab">,
  tabs: readonly SideTab[],
): SideTab | undefined => {
  if (side.minimised) return undefined;
  return side.tab !== undefined && tabs.includes(side.tab)
    ? side.tab
    : tabs.find((each) => each !== "screen");
};

/**
 * The top-row icon the panel folds to. Its mark says a screen is still live while the panel is
 * away. Activity returns through More or the status peek.
 */
export function SideChip({ tabs, screen }: SideView) {
  const side = useCompanion((s) => s.side);
  const showSide = useCompanion((s) => s.showSide);
  const tab = foldedTab(side, tabs, screen);
  if (tab === undefined || tab === "activity") return null;
  const live = screen?.screen != null;
  if (live)
    return (
      <>
        <Button
          size="sm"
          variant="outline"
          className="companion-icon"
          aria-label="Watch screen · live"
          data-testid="companion-side-chip"
          onClick={() => showSide("screen")}
        >
          <LiveDot /> Watch
        </Button>
        <StopScreen key={screen.screen.threadId} owner={screen.screen.threadId} />
      </>
    );
  return (
    <CompanionIcon
      kind="panel"
      label={`Show ${TAB_NAME[tab]}`}
      testId="companion-side-chip"
      onClick={() => showSide(tab)}
    />
  );
}

function StopScreen({ owner }: { owner: ThreadId }) {
  const api = useApi();
  const [stopping, setStopping] = useState(false);
  const stop = () => {
    setStopping(true);
    void api
      .computerViewStop(owner)
      .catch((error: unknown) => console.error("companion: stop screen", error))
      .finally(() => setStopping(false));
  };
  return (
    <Button size="sm" variant="outline" pending={stopping} onClick={stop}>
      Stop
    </Button>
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
  talkTo,
  tasks,
  freshActivity,
}: SideView & {
  /** The thread a mock's pick is sent to, and whose steps the Activity tab shows. */
  talkTo: ThreadId | undefined;
  freshActivity?: boolean;
  tasks: readonly CompanionTask[];
}) {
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
  const tab = visibleTab(side, tabs);
  const panel = useRef<HTMLElement>(null);
  const wasActivity = useRef(false);
  useLayoutSync(() => {
    if (tab === "activity" && !wasActivity.current)
      panel.current
        ?.querySelector<HTMLElement>('[aria-selected="true"]')
        ?.focus({ preventScroll: true });
    if (wasActivity.current && side.minimised)
      (
        document.getElementById("companion-input") ??
        document.querySelector<HTMLElement>(".companion-topline")
      )?.focus({ preventScroll: true });
    wasActivity.current = tab === "activity";
  }, [tab, side.minimised]);
  if (tab === undefined || sheet !== undefined) return null;
  const owner = screen?.screen?.threadId;
  const live = owner !== undefined;
  return (
    <section
      ref={panel}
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
              {each === "activity" && freshActivity && (
                <span className="ml-1 inline-block size-1.5 rounded-full bg-muted-foreground">
                  <span className="sr-only">New activity</span>
                </span>
              )}
            </button>
          ))}
        </div>
        <Button size="xs" variant="ghost" onClick={minimise}>
          Minimise
        </Button>
        {live && <StopScreen key={owner} owner={owner} />}
      </header>
      {tab === "screen" && screen !== undefined && (
        <>
          {live && screen.connected ? (
            <VisiblePicture>
              <ScreenPicture key={owner} owner={owner} />
            </VisiblePicture>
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
      {tab === "preview" && side.preview !== undefined && (
        <VisiblePicture>
          <Preview key={side.preview} threadId={side.preview} onOpen={() => onOpen(side.preview)} />
        </VisiblePicture>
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
  readonly screen: SharedScreen | undefined;
}

/** A preview stays selectable without holding its page or pictures while folded. */
export function useSideView(screen: SharedScreen | undefined): Pick<SideView, "tabs"> {
  const side = useCompanion((s) => s.side);
  const serverPages = useServerBrowser();
  return { tabs: sideTabs(side, screen, serverPages && side.preview !== undefined) };
}

/** Says a screen is shared to a screen reader, as the icon's mark says it to the eye. */
export function SharingStatus({ screen }: { screen: SharedScreen | undefined }) {
  return screen?.screen == null ? null : (
    <span className="sr-only" role="status">
      The agent is using a private screen
    </span>
  );
}
