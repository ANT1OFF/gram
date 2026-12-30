import type { ThreadSummary, WorkspaceId } from "@gram/contracts";
import {
  AppWindow,
  Bell,
  ChevronDown,
  Ellipsis,
  Eye,
  FileDiff,
  FileText,
  Focus,
  FolderTree,
  GitPullRequest,
  Globe,
  Maximize2,
  MessageCircleMore,
  Minimize2,
  Plug,
  SquareChevronRight,
  Logs,
  SquareTerminal,
  MessagesSquare,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { Menu } from "@base-ui/react/menu";
import { Suspense, useEffect, useRef, type ReactNode } from "react";

import { useServes } from "@/api/use-serves";
import { useSideChatStore } from "@/side-chat/side-chat-store";
import { Hint } from "@/components/hint";
import { Button } from "@/components/ui/button";
import { loadMarkdown } from "@/components/ai-elements/markdown-loader";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useShortcutHint, withHint } from "@/keyboard/use-shortcut-hint";
import { useSubscription } from "@/lib/effects";
import { cn } from "@/lib/utils";
import { useRouteThreadId } from "@/shell/route-params";
import { useNotificationHistory, unreadNotifications } from "@/stores/notifications";
import { PreviewSuggestionNotice } from "@/panels/preview-suggestion";
import { useReviewRequests } from "@/reviews/use-review-requests";
import { useFeature, useServerBrowser } from "@/settings/use-diagnostics";
import { panelWorkersOnly, useEmbedShell, useRoomySidebar, useWorkersWord } from "@/embed/store";
import { usePhone } from "@/lib/use-phone";
import { PHONE_SEGMENT, PhonePanelHeader, PhoneWorkspaceRow } from "@/shell/phone-panels";
import {
  fitShell,
  isReviewTab,
  reviewsTabShown,
  useLayoutStore,
  type RightPanelTab,
} from "@/stores/layout";
import { useThreadsStore } from "@/stores/threads";
import { usePrTally } from "@/panels/use-pr-tally";
import { usePages } from "@/pages/page-queries";
import { besideShown, useBesideStore } from "@/orchestration/beside-store";
import { PhoneWorkBar, ShipButton } from "@/orchestration/work-lazy";
import { useCommandViewStore } from "@/thread/command-view-store";

import { LoadedPart } from "./loaded-part";
import { foldedTabs, tabNamed, useTabLabelFit } from "./panel-tab-labels";
import { useKeepReadingPlace } from "./review-room";
import type * as PanelTabs from "./right-panel-tabs";

type ShownTab = RightPanelTab | "thread" | "command";

interface PanelTab {
  value: ShownTab;
  label: string;
  icon: LucideIcon;
  primary?: true;
}

const TABS: PanelTab[] = [
  { value: "workers", label: "Workers", icon: Workflow, primary: true },
  { value: "jobs", label: "Jobs", icon: Logs, primary: true },
  { value: "diff", label: "Diff", icon: FileDiff, primary: true },
  { value: "pr", label: "PR", icon: GitPullRequest, primary: true },
  { value: "files", label: "Files", icon: FolderTree, primary: true },
  { value: "terminal", label: "Terminal", icon: SquareTerminal, primary: true },
  { value: "sideChat", label: "Side chat", icon: MessageCircleMore },
  { value: "preview", label: "Preview", icon: Globe },
  { value: "docs", label: "Docs", icon: FileText },
  { value: "pages", label: "Pages", icon: AppWindow },
  { value: "connectors", label: "Connectors", icon: Plug },
  { value: "reviews", label: "Reviews", icon: Eye },
  { value: "notifications", label: "Notifications", icon: Bell },
];

const THREAD_TAB: PanelTab = {
  value: "thread",
  label: "Thread",
  icon: MessagesSquare,
  primary: true,
};

const COMMAND_TAB: PanelTab = {
  value: "command",
  label: "Command",
  icon: SquareChevronRight,
  primary: true,
};

let tabsLoad: Promise<typeof PanelTabs> | undefined;
let tabsLoaded: typeof PanelTabs | undefined;

/**
 * The tabs' contents, and the markdown their PR and review comments are shown in: loaded after the
 * shell's first paint, so an open panel's tab appears once, already rendered.
 */
export const preloadRightPanel = () => {
  tabsLoad ??= Promise.all([import("./right-panel-tabs"), loadMarkdown().catch(() => {})]).then(
    ([tabs]) => (tabsLoaded = tabs),
    (error: unknown) => {
      tabsLoad = undefined;
      throw error;
    },
  );
  return tabsLoad;
};

const PANEL_PART = {
  part: { preload: preloadRightPanel, current: () => tabsLoaded },
  unloaded: "Gram couldn't load this panel.",
  testId: "right-panel-unloaded",
};

const WORKERS_ONLY_TABS: ReadonlySet<ShownTab> = new Set(["workers", "thread", "sideChat"]);

const NOT_ORCHESTRATOR_VIEWS: ReadonlySet<ShownTab> = new Set([
  "workers",
  "thread",
  "command",
  "pr",
]);

/**
 * Applies an agent's `ui.showPanel` for the viewed thread. Called from the shell rather than the
 * panel, which isn't mounted while hidden.
 */
export function useShowPanelRequests() {
  const threadId = useRouteThreadId();
  const requestPanel = useLayoutStore((s) => s.requestPanel);
  const previewPane = useFeature("previewPane");
  const serverPage = useServerBrowser();

  useSubscription(
    () =>
      useThreadsStore.subscribe((s, prev) => {
        if (s.showPanel && s.showPanel !== prev.showPanel) {
          requestPanel(s.showPanel, threadId, { previewPane, serverPage });
        }
      }),
    [threadId, requestPanel, previewPane, serverPage],
  );
}

export function RightPanel() {
  const storedTab = useLayoutStore((s) => s.panelTab);
  const reviewsHere = useLayoutStore(reviewsTabShown);
  const requestsHere = useLayoutStore((s) => s.reviewRequestsPlacement === "panel");
  const openPrsHere = useLayoutStore((s) => s.openPrsPlacement === "panel");
  const shellPreview = useFeature("previewPane");
  const workspaceId = useRouteWorkspace();
  const workersHere = workspaceId !== undefined;
  const pinnedHere = (usePages(workspaceId).data?.pages.length ?? 0) > 0;
  const pagesHere = workspaceId !== undefined && (pinnedHere || storedTab === "pages");
  const notificationCount = useNotificationHistory(unreadNotifications);
  const reviewCount = useReviewRequests().data?.requests.length ?? 0;
  const routeThreadId = useRouteThreadId();
  const pageOpen = useLayoutStore(
    (s) => routeThreadId !== undefined && s.previewPages[routeThreadId]?.file !== undefined,
  );
  const serverBrowser = useServerBrowser();
  const previewHere = serverBrowser || shellPreview || pageOpen;
  const sideChatHere = useServes("sideChat.ask") && routeThreadId !== undefined;
  const sideChatBegun = useSideChatStore(
    (s) => routeThreadId !== undefined && !!s.views[routeThreadId]?.messages.length,
  );
  const jobsHere = useThreadsStore(
    (s) => routeThreadId !== undefined && !!s.byId[routeThreadId]?.thread.jobs?.length,
  );
  const routeIsOrchestrator = useThreadsStore(
    (s) => routeThreadId === undefined || s.byId[routeThreadId]?.thread.spawnedBy === undefined,
  );
  const workersOnly = useThreadsStore((s) => {
    const summary = routeThreadId === undefined ? undefined : s.byId[routeThreadId];
    return (
      summary !== undefined &&
      panelWorkersOnly(useEmbedShell.getState().panel, {
        orchestrator: summary.thread.role === "orchestrator",
        threadInRepo: summary.git?.repo ?? summary.thread.checkout.kind === "worktree",
      })
    );
  });
  const panelTab =
    workersOnly && workersHere && !(storedTab === "sideChat" && sideChatHere)
      ? "workers"
      : (storedTab === "jobs" && !jobsHere) ||
          (storedTab === "reviews" && !reviewsHere) ||
          (storedTab === "sideChat" && !sideChatHere) ||
          (storedTab === "preview" && !previewHere) ||
          (storedTab === "workers" && !workersHere) ||
          (storedTab === "pages" && !pagesHere) ||
          storedTab === "needsYou"
        ? "diff"
        : storedTab;
  const besideWorker = useBesideStore((s) => (s.restored ? undefined : s.worker));
  const besideRecord = useBesideStore((s) => s.record);
  const besideOn = useBesideStore((s) => besideShown(s) !== undefined);
  const setBesideShown = useBesideStore((s) => s.setShown);
  const openCommand = useCommandViewStore((s) => s.open);
  const commandHere = useLayoutStore(
    (s) =>
      openCommand !== undefined &&
      (openCommand.threadId === routeThreadId || s.grid.panes.includes(openCommand.threadId)),
  );
  const command = commandHere ? openCommand : undefined;
  const commandOn = useCommandViewStore((s) => s.shown) && command !== undefined;
  const setCommandShown = useCommandViewStore((s) => s.setShown);
  const phone = usePhone();
  const sideChatListed = sideChatHere && (phone || sideChatBegun || panelTab === "sideChat");
  const over = useLayoutStore((s) => fitShell(s).panel === "over");
  const roomy = useRoomySidebar();
  const phoneHeader = phone && over && routeThreadId !== undefined;
  const tab: ShownTab = commandOn ? "command" : besideOn ? "thread" : panelTab;
  const setPanelTab = useLayoutStore((s) => s.setPanelTab);
  const setTab = (value: ShownTab) => {
    setCommandShown(value === "command");
    setBesideShown(value === "thread" || (value === "workers" && besideWorker !== undefined));
    if (value !== "thread" && value !== "command") setPanelTab(value);
  };
  const tabList = useRef<HTMLDivElement>(null);
  const word = useWorkersWord();
  const shownTabs = [
    ...(besideWorker === undefined || !phoneHeader ? [] : [THREAD_TAB]),
    ...(command === undefined ? [] : [COMMAND_TAB]),
    ...TABS,
  ]
    .filter(
      (t) =>
        (t.value !== "jobs" || jobsHere) &&
        (t.value !== "reviews" || reviewsHere) &&
        (t.value !== "sideChat" || sideChatListed) &&
        (t.value !== "preview" || previewHere) &&
        (t.value !== "workers" || workersHere) &&
        (t.value !== "pages" || pagesHere) &&
        (!workersOnly || WORKERS_ONLY_TABS.has(t.value)),
    )
    .map((t) => (t.value === "workers" ? { ...t, label: word } : t));
  const expanded = useLayoutStore((s) => s.panelExpanded);
  const focused = useLayoutStore((s) => s.reviewFocus);
  const reviewAction = tab !== "thread" && tab !== "command" && isReviewTab(tab) && !expanded;
  const labelFit = useTabLabelFit(tabList, tab);
  const aside = useRef<HTMLElement>(null);
  useKeepReadingPlace(aside);
  useEffect(() => {
    tabList.current
      ?.querySelector<HTMLElement>(`[data-panel-tab="${tab}"]`)
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [tab]);
  const known = useThreadsStore(
    (s) => routeThreadId !== undefined && (!s.current || s.byId[routeThreadId] !== undefined),
  );
  const threadId = known ? routeThreadId : undefined;
  const busyTerminals = useThreadsStore((s) =>
    threadId === undefined ? "" : terminalsBusyText(s.byId[threadId]?.terminalProcesses),
  );
  const prTally = usePrTally(threadId);
  const faces = shownTabs.map((t): TabFaceProps => {
    const count =
      t.value === "notifications"
        ? notificationCount
        : t.value === "reviews" && requestsHere
          ? reviewCount
          : 0;
    const busy = t.value === "terminal" && busyTerminals !== "";
    const tally = t.value === "pr" && prTally > 0 ? prTally : undefined;
    const face = tally === undefined ? t : { ...t, label: "PRs" };
    const name =
      count > 0
        ? `${t.label}, ${count} ${t.value === "notifications" ? "unread" : "waiting"}`
        : busy
          ? `${t.label}: ${busyTerminals}`
          : tally !== undefined
            ? `PRs, ${tally} pull requests`
            : t.label;
    return { tab: face, count, busy, name, tally };
  });
  const flags = faces.map((f) => ({
    primary: f.tab.primary === true,
    active: f.tab.value === tab,
    pinned: f.count > 0 || f.busy,
  }));
  const rareFolds = flags.some((f) => !f.primary && !f.active && !f.pinned) ? 1 : 0;
  const foldFlags = foldedTabs(flags, phoneHeader ? rareFolds : labelFit.folds);
  const changed = useThreadsStore((s) =>
    threadId === undefined ? 0 : (s.byId[threadId]?.git?.changedFiles ?? 0),
  );
  const setExpanded = useLayoutStore((s) => s.setPanelExpanded);
  const folded = faces.filter((_, i) => foldFlags[i]);
  const inStrip = faces.filter((_, i) => !foldFlags[i]);

  const phoneWork = phoneHeader && tab === "workers";
  if (
    (!phoneHeader || phoneWork) &&
    workspaceId !== undefined &&
    (tab === "workers" || tab === "thread")
  ) {
    const views = faces
      .filter((face) => !NOT_ORCHESTRATOR_VIEWS.has(face.tab.value))
      .map((face) => ({ value: face.tab.value, label: face.tab.label, icon: face.tab.icon }));
    const ownLabel = routeIsOrchestrator ? undefined : "This thread";
    return (
      <aside
        ref={aside}
        data-testid="right-panel"
        data-mode="workers"
        data-surface="chrome"
        className="flex min-h-0 flex-1 flex-col border-l border-border bg-panel phone:border-l-0"
      >
        {phoneWork ? (
          <>
            <PhonePanelHeader
              tab={word}
              centred={roomy}
              action={<ShipButton workspaceId={workspaceId} />}
            />
            <PhoneWorkspaceRow />
          </>
        ) : (
          <div className="h-(--titlebar-height) shrink-0 [-webkit-app-region:drag]" />
        )}
        <Suspense fallback={null}>
          <LoadedPart {...PANEL_PART}>
            {({ WorkersMode }) => (
              <WorkersMode
                workspaceId={workspaceId}
                worker={besideOn ? besideWorker : undefined}
                record={besideRecord}
                closable={!phoneWork}
                orchestrator={
                  phoneWork || views.length === 0
                    ? undefined
                    : {
                        views,
                        label: ownLabel,
                        onPick: (value) => {
                          const view = views.find((each) => each.value === value);
                          if (view !== undefined) setTab(view.value);
                        },
                      }
                }
              />
            )}
          </LoadedPart>
        </Suspense>
      </aside>
    );
  }

  const tabFrame = (content: ReactNode) => (
    <TabsContent
      key={tab}
      value={tab}
      aria-busy={content === null || undefined}
      className="flex min-h-0 flex-col"
    >
      {content}
    </TabsContent>
  );

  return (
    <aside
      ref={aside}
      data-testid="right-panel"
      data-surface="chrome"
      className="flex min-h-0 flex-1 flex-col border-l border-border bg-panel"
    >
      {phoneHeader ? (
        <PhonePanelHeader tab={tab} centred={roomy} />
      ) : (
        <div className="h-(--titlebar-height) shrink-0 [-webkit-app-region:drag]" />
      )}
      <PreviewSuggestionNotice threadId={threadId} />
      <Tabs
        value={tab}
        onValueChange={(value: ShownTab) => setTab(value)}
        className="min-h-0 flex-1"
      >
        <div
          className={cn(
            "relative flex items-center",
            phoneHeader
              ? "mx-3 mb-1 shrink-0 gap-0.5 rounded-xl bg-muted p-0.5"
              : "border-b border-border pr-2",
          )}
        >
          {phoneHeader && (
            <button
              type="button"
              data-testid="phone-panel-to-chat"
              className={cn(PHONE_SEGMENT, "flex-auto text-muted-foreground hover:text-foreground")}
              onClick={() => setExpanded(false)}
            >
              Chat
            </button>
          )}
          <TabsList
            ref={tabList}
            data-label-fit={phoneHeader ? "all" : labelFit.tabs}
            className={cn(
              "min-w-0 overflow-x-auto border-b-0 [&>[data-slot=tabs-indicator]]:hidden",
              phoneHeader ? "contents" : !reviewAction && "flex-1",
            )}
          >
            {inStrip.map((face) => (
              <Hint
                key={face.tab.value}
                label={face.name}
                side="top"
                render={
                  <TabsTrigger
                    value={face.tab.value}
                    data-panel-tab={face.tab.value}
                    data-primary={face.tab.primary}
                    aria-label={face.name}
                    className={
                      phoneHeader
                        ? cn(
                            PHONE_SEGMENT,
                            "flex-auto font-normal aria-selected:bg-background aria-selected:font-semibold aria-selected:shadow-raised",
                          )
                        : cn(
                            TAB_BOX,
                            "relative my-1 hover:bg-muted focus-visible:bg-muted aria-selected:bg-muted after:absolute after:inset-x-1.5 after:-bottom-1 after:h-0.5 after:rounded-full after:bg-transparent after:transition-colors after:duration-(--dur-fast) aria-selected:after:bg-primary",
                          )
                    }
                  />
                }
              >
                <TabFace
                  {...face}
                  named={phoneHeader || tabNamed(labelFit.tabs, face.tab.value === tab)}
                  plain={phoneHeader}
                  testIds
                />
                {phoneHeader && face.tab.value === "diff" && changed > 0 && (
                  <span aria-hidden className="tabular-nums opacity-80">
                    {changed}
                  </span>
                )}
              </Hint>
            ))}
          </TabsList>
          {folded.length > 0 && <MoreTabs faces={folded} onPick={setTab} phone={phoneHeader} />}
          <div
            aria-hidden
            inert
            data-tab-measure
            className="pointer-events-none invisible absolute top-0 left-0 flex h-0 w-max overflow-hidden"
          >
            {faces.map((face) => (
              <span
                key={face.tab.value}
                data-measure-tab={face.tab.value}
                data-primary={face.tab.primary}
                data-pinned={face.count > 0 || face.busy ? "" : undefined}
                className={TAB_BOX}
              >
                <TabFace {...face} named />
              </span>
            ))}
            <span data-measure-more className={MORE_BOX}>
              <MoreFace />
            </span>
          </div>
          {reviewAction ? (
            <ReviewFocusAction focused={focused} words={labelFit.action} />
          ) : (
            !phoneHeader && <ExpandToggle />
          )}
        </div>
        <Suspense fallback={tabFrame(null)}>
          <LoadedPart {...PANEL_PART} frame={tabFrame}>
            {({ RightPanelTabs }) => (
              <RightPanelTabs
                threadId={threadId}
                workspaceId={workspaceId}
                besideWorker={besideWorker}
                besideRecord={besideRecord}
                command={command}
                previewHere={previewHere}
                reviewsHere={reviewsHere}
                requestsHere={requestsHere}
                openPrsHere={openPrsHere}
              />
            )}
          </LoadedPart>
        </Suspense>
        {phoneHeader && threadId !== undefined && isReviewTab(panelTab) && (
          <PhoneWorkBar threadId={threadId} />
        )}
      </Tabs>
    </aside>
  );
}

const TAB_BOX =
  "flex h-7 min-w-7 shrink-0 items-center justify-center rounded-md px-1.5 text-meta font-medium";
const MORE_BOX = "flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-meta font-medium";

interface TabFaceProps {
  tab: PanelTab;
  count: number;
  busy: boolean;
  name: string;
  tally?: number | undefined;
}

function TabFace({
  tab,
  count,
  tally,
  busy,
  named,
  plain = false,
  testIds = false,
}: TabFaceProps & { named: boolean; plain?: boolean; testIds?: boolean }) {
  return (
    <>
      <span className={cn("relative flex", plain && !busy && "hidden")}>
        {!plain && <tab.icon aria-hidden className="size-icon-row" />}
        {busy && (
          <span
            aria-hidden
            data-testid={testIds ? "terminal-busy" : undefined}
            className={cn(
              "size-1.5 rounded-full bg-status-working",
              !plain && "absolute -top-0.5 -right-0.5",
            )}
          />
        )}
      </span>
      <span aria-hidden data-tab-label className={cn("overflow-hidden", !named && "max-w-0")}>
        <span className={cn("block whitespace-nowrap", !plain && "pl-1.5")}>{tab.label}</span>
      </span>
      {tally !== undefined && (
        <span
          data-testid={testIds ? "pr-tab-count" : undefined}
          className="ml-1 font-normal text-muted-foreground tabular-nums"
        >
          {tally}
        </span>
      )}
      {count > 0 && (
        <span
          data-testid={
            !testIds
              ? undefined
              : tab.value === "notifications"
                ? "notifications-tab-count"
                : "reviews-tab-count"
          }
          className="ml-1.5 text-muted-foreground tabular-nums"
        >
          {count}
        </span>
      )}
    </>
  );
}

function MoreFace() {
  return (
    <>
      More
      <ChevronDown aria-hidden className="size-icon-chip" />
    </>
  );
}

const MENU_POPUP =
  "z-50 min-w-44 origin-(--transform-origin) rounded-md border border-edge bg-popover p-1 text-popover-foreground shadow-overlay outline-none transition-[opacity,scale] duration-(--dur-fast) data-[ending-style]:scale-98 data-[ending-style]:opacity-0 data-[starting-style]:scale-98 data-[starting-style]:opacity-0";
const MENU_ITEM =
  "flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-body outline-none select-none data-[highlighted]:row-cursor";

function MoreTabs({
  faces,
  onPick,
  phone = false,
}: {
  faces: readonly TabFaceProps[];
  onPick: (tab: ShownTab) => void;
  phone?: boolean;
}) {
  return (
    <Menu.Root>
      <Hint
        label={`More tabs: ${faces.map((f) => f.tab.label).join(", ")}`}
        side="left"
        render={
          <Menu.Trigger
            data-panel-more
            data-testid="panel-more"
            aria-label="More tabs"
            className={
              phone
                ? cn(
                    PHONE_SEGMENT,
                    "w-9 flex-none text-muted-foreground hover:text-foreground data-popup-open:text-foreground",
                  )
                : cn(
                    MORE_BOX,
                    "my-1 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-muted data-popup-open:text-foreground",
                  )
            }
          />
        }
      >
        {phone ? <Ellipsis aria-hidden className="size-icon-row" /> : <MoreFace />}
      </Hint>
      <Menu.Portal>
        <Menu.Positioner align="start" sideOffset={4} className="isolate z-50 outline-none">
          <Menu.Popup data-surface="overlay" data-testid="panel-more-menu" className={MENU_POPUP}>
            {faces.map((face) => (
              <Menu.Item
                key={face.tab.value}
                data-panel-more-tab={face.tab.value}
                aria-label={face.name}
                className={MENU_ITEM}
                onClick={() => onPick(face.tab.value)}
              >
                <face.tab.icon
                  aria-hidden
                  className="size-icon-row shrink-0 text-muted-foreground"
                />
                {face.tab.label}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function ExpandToggle() {
  const expanded = useLayoutStore((s) => s.panelExpanded);
  const setExpanded = useLayoutStore((s) => s.setPanelExpanded);
  const restoreHint = useShortcutHint("panel.restore");
  const label = expanded ? "Restore panel width" : "Expand panel";
  return (
    <Hint
      label={expanded ? withHint(label, restoreHint) : label}
      side="top"
      render={
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          className="ml-auto shrink-0 text-muted-foreground"
          onClick={() => setExpanded(!expanded)}
        />
      }
    >
      {expanded ? <Minimize2 /> : <Maximize2 />}
    </Hint>
  );
}

function ReviewFocusAction({ focused, words }: { focused: boolean; words: boolean }) {
  const toggle = useLayoutStore((s) => s.toggleReviewFocus);
  const narrow = useLayoutStore((s) => !focused && fitShell(s).reviewNarrow);
  const focusHint = useShortcutHint("review.focus");
  const restoreHint = useShortcutHint("panel.restore");
  const label = focused ? "Restore" : "Focus review";
  const hint = focused ? restoreHint : focusHint;
  return (
    <Hint
      label={
        narrow
          ? `Too narrow to read beside the conversation.\n${withHint("Focus review gives it the window, the conversation a strip beside it", hint)}`
          : withHint(label, hint)
      }
      side="top"
      render={
        <Button
          variant={narrow ? "outline" : "ghost"}
          size="sm"
          aria-label={label}
          data-testid="review-focus"
          data-words={words}
          data-narrow={narrow}
          className={cn(
            "h-7 shrink-0 gap-0 px-1.5 text-meta",
            !narrow && "text-muted-foreground hover:text-foreground",
          )}
          onClick={toggle}
        />
      }
    >
      {focused ? (
        <Minimize2 aria-hidden className="size-icon-row" />
      ) : (
        <Focus aria-hidden className="size-icon-row" />
      )}
      <span aria-hidden data-action-label className={cn("overflow-hidden", !words && "max-w-0")}>
        <span data-action-label-text className="block pl-1.5 whitespace-nowrap">
          {label}
        </span>
      </span>
    </Hint>
  );
}

const terminalsBusyText = (processes: ThreadSummary["terminalProcesses"]): string =>
  processes === undefined || processes.length === 0
    ? ""
    : `${processes.map((p) => p.command).join(" and ")} running`;

function useRouteWorkspace(): WorkspaceId | undefined {
  const threadId = useRouteThreadId();
  return useThreadsStore((s) =>
    threadId === undefined ? undefined : (s.byId[threadId]?.thread.workspaceId ?? undefined),
  );
}
