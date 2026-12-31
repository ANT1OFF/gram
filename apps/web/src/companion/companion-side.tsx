import { ThreadId } from "@gram/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useRef, type ReactNode } from "react";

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

/** The tabs the panel has something for, in their order. */
export const sideTabs = (
  side: Pick<CompanionSide, "mock" | "activity">,
  preview: boolean,
): readonly SideTab[] => [
  ...(side.activity ? (["activity"] as const) : []),
  ...(preview ? (["preview"] as const) : []),
  ...(side.mock !== undefined ? (["mock"] as const) : []),
];

const TAB_NAME: Record<SideTab, string> = {
  activity: "Activity",
  preview: "Preview",
  mock: "Mock",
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

/**
 * The tab the folded panel comes back on: the one it was folded on, else its first; `undefined`
 * while it isn't folded.
 */
export const foldedTab = (
  side: Pick<CompanionSide, "minimised" | "tab">,
  tabs: readonly SideTab[],
): SideTab | undefined => {
  if (!side.minimised) return undefined;
  return side.tab !== undefined && tabs.includes(side.tab) ? side.tab : tabs[0];
};

/** The tab on show: the chosen one, or the first where the panel no longer has it. */
export const visibleTab = (
  side: Pick<CompanionSide, "minimised" | "tab">,
  tabs: readonly SideTab[],
): SideTab | undefined => {
  if (side.minimised) return undefined;
  return side.tab !== undefined && tabs.includes(side.tab) ? side.tab : tabs[0];
};

/** The top-row icon the panel folds to. Activity returns through More or the status peek. */
export function SideChip({ tabs }: SideView) {
  const side = useCompanion((s) => s.side);
  const showSide = useCompanion((s) => s.showSide);
  const tab = foldedTab(side, tabs);
  if (tab === undefined || tab === "activity") return null;
  return (
    <CompanionIcon
      kind="panel"
      label={`Show ${TAB_NAME[tab]}`}
      testId="companion-side-chip"
      onClick={() => showSide(tab)}
    />
  );
}

/**
 * The panel beside the chat: the agent's steps, a preview server's page and a mock's directions, a
 * tab each, shown only when there is one. Minimise folds it to its chip without stopping anything.
 */
export function SidePanel({
  tabs,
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
      </header>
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
}

/** A preview stays selectable without holding its page or pictures while folded. */
export function useSideView(): SideView {
  const side = useCompanion((s) => s.side);
  const serverPages = useServerBrowser();
  return { tabs: sideTabs(side, serverPages && side.preview !== undefined) };
}
