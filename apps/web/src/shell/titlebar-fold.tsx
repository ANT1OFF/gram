import { Menu } from "@base-ui/react/menu";
import type { GridPreset, ProjectId, ThreadId, WorkspaceState } from "@gram/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  BookOpen,
  Brain,
  BroomSparkles,
  CheckIcon,
  ChevronRightIcon,
  CirclePause,
  CirclePlay,
  Ellipsis,
  Focus,
  History,
  LayoutDashboard,
  MessageSquare,
  Moon,
  Network,
  PanelsTopLeft,
  Play,
  Settings2,
  Telescope,
  Workflow,
  CircleDot,
} from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { useHistoryStore } from "@/history/history-view";
import { useShortcutHint } from "@/keyboard/use-shortcut-hint";
import { MENU_ITEM, MENU_LABEL, MENU_POPUP } from "@/lib/selection";
import { useEmbedShell, useGramSettingKept, useThreadsWorkspaceNoun } from "@/embed/store";
import { useCompanion } from "@/companion/companion-store";
import { EXPLAIN } from "@/lib/explain";
import { seeTerm } from "@/lib/first-use";
import { usePhone, useTouch } from "@/lib/use-phone";
import { cn } from "@/lib/utils";
import { useWorkspaces } from "@/orchestration/use-orchestration";
import { DISCOVER_QUEUED, DISCOVER_SENT } from "@/orchestration/board-model";
import { useDiscover, useTidyUp } from "@/orchestration/use-board-actions";
import { showWorkersTab, useWorkersNow } from "@/orchestration/workers-tab";
import { useWorkspacePause } from "@/orchestration/workspace-pause-button";
import { RunScriptMenuItems } from "@/scripts/run-script-menu";
import { useProjectScripts } from "@/scripts/use-project-scripts";
import { openWorkspaceSettings } from "@/settings/workspace-sheet";
import { GRID_PRESETS, PRESET_LABELS, useLayoutStore } from "@/stores/layout";
import { useThreadsStore } from "@/stores/threads";
import { pauseClock } from "@/thread/orchestration-model";
import { ConversationOnlyItem } from "@/thread/conversation-only-toggle";
import { AllActivityItem, useThreadMenu } from "@/thread/thread-menu";
import { chatRoute, switcherChecked, useViewStore, type AppView } from "@/views/view-store";
import { useViewWorkspace } from "@/views/view-workspace";

import { PresetGlyph } from "./preset-glyph";
import { useSwitchWorkspace } from "./workspace-switcher";
import { useTitlebarOutline } from "./titlebar-outline";
import { SettingsItem, UsageItem } from "./window-menu-items";
import { FOLD_ALL, FOLD_ICONS, useTitlebarSlot, useTitlebarThread } from "./titlebar-slot";

const SEPARATOR = <div role="separator" className="-mx-1 my-1 h-px bg-border" />;

const FOCUS_RETURN_MS = 500;

function Described({ label, line }: { label: ReactNode; line: string }) {
  return (
    <span className="flex max-w-64 min-w-0 flex-col">
      {label}
      <span
        aria-hidden
        data-testid="menu-item-line"
        className="text-meta whitespace-normal text-muted-foreground"
      >
        {line}
      </span>
    </span>
  );
}

function Keys({ id }: { id: string }) {
  const hint = useShortcutHint(id);
  return hint ? (
    <span className="ml-auto pl-4 text-meta text-muted-foreground phone:hidden">{hint}</span>
  ) : null;
}

function Current({ children }: { children: ReactNode }) {
  return (
    <span className="ml-auto max-w-32 truncate pl-4 text-meta text-muted-foreground">
      {children}
    </span>
  );
}

function Submenu({
  label,
  icon,
  current,
  testId,
  popupTestId,
  popupLabel = label,
  children,
}: {
  label: string;
  icon: ReactNode;
  current?: ReactNode;
  testId: string;
  popupTestId?: string;
  popupLabel?: string;
  children: ReactNode;
}) {
  return (
    <Menu.SubmenuRoot>
      <Menu.SubmenuTrigger
        data-testid={testId}
        className={cn(MENU_ITEM, "data-[popup-open]:row-cursor")}
      >
        {icon}
        {label}
        {current === undefined ? <span className="ml-auto" /> : <Current>{current}</Current>}
        <ChevronRightIcon aria-hidden className="text-muted-foreground" />
      </Menu.SubmenuTrigger>
      <Menu.Portal>
        <Menu.Positioner
          side="left"
          align="start"
          alignOffset={-4}
          className="isolate z-50 outline-none"
        >
          <Menu.Popup
            data-testid={popupTestId}
            aria-label={popupLabel}
            className={cn(MENU_POPUP, "max-h-80 overflow-y-auto", PHONE_MENU)}
          >
            {children}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.SubmenuRoot>
  );
}

function ContentsSubmenu({ threadId }: { threadId: ThreadId }) {
  const outline = useTitlebarOutline((s) =>
    s.outline?.threadId === threadId ? s.outline : undefined,
  );
  if (outline === undefined || (outline.chapters.length === 0 && !outline.earlier)) return null;
  return (
    <Submenu
      label="Contents"
      testId="menu-contents"
      popupTestId="toc"
      popupLabel="Loaded conversation"
      icon={<BookOpen aria-hidden />}
      current={outline.chapters.length === 0 ? undefined : outline.chapters.length}
    >
      <div className="px-2 py-1 text-meta text-muted-foreground">Loaded prompts and chapters</div>
      {outline.earlier && outline.onLoadEarlier && (
        <Menu.Item
          className={MENU_ITEM}
          disabled={outline.loadingEarlier}
          onClick={outline.onLoadEarlier}
        >
          {outline.loadingEarlier
            ? "Loading earlier prompts and chapters…"
            : outline.earlierFailed
              ? "Couldn't load earlier prompts and chapters. Try again"
              : "Load earlier prompts and chapters"}
        </Menu.Item>
      )}
      {outline.chapters.map((chapter) => (
        <Menu.Item
          key={chapter.id}
          className={cn(MENU_ITEM, "w-72 max-w-[calc(100vw-2rem)] wrap-anywhere")}
          onClick={() => outline.jump(chapter.messageId)}
        >
          {chapter.title}
        </Menu.Item>
      ))}
    </Submenu>
  );
}

const TidyContext = createContext<ReturnType<typeof useTidyUp> | undefined>(undefined);
const DiscoverContext = createContext<ReturnType<typeof useDiscover> | undefined>(undefined);

export function TidyScope({ state, children }: { state: WorkspaceState; children: ReactNode }) {
  const tidy = useTidyUp(state);
  const discover = useDiscover(state);
  useEffect(() => {
    if (discover.sent === undefined) return;
    useThreadsStore.getState().applyEvent({
      type: "notify",
      kind: "info",
      title: "Asked the orchestrator to discover the workspace",
      body: discover.sent === "queued" ? DISCOVER_QUEUED : DISCOVER_SENT,
    });
  }, [discover.sent]);
  useEffect(() => {
    if (tidy.sent === undefined) return;
    useThreadsStore.getState().applyEvent({
      type: "notify",
      kind: "info",
      title: "Asked the orchestrator to tidy up",
      body:
        tidy.sent === "queued"
          ? "It starts once its current turn ends."
          : "It summarises what it changed when it is done.",
    });
  }, [tidy.sent]);
  return (
    <TidyContext value={tidy}>
      <DiscoverContext value={discover}>{children}</DiscoverContext>
    </TidyContext>
  );
}

export function DiscoverItem() {
  const discover = useContext(DiscoverContext);
  const noun = useThreadsWorkspaceNoun().toLowerCase();
  if (discover === undefined) return null;
  return (
    <Menu.Item
      data-testid="folded-discover"
      data-sent={discover.sent}
      disabled={discover.blocked !== undefined || discover.resting}
      aria-description={
        discover.blocked === undefined && discover.sent === undefined ? EXPLAIN.discover : undefined
      }
      className={cn(MENU_ITEM, "items-start")}
      onClick={() => void discover.send()}
    >
      <Telescope aria-hidden className="mt-0.5" />
      {discover.blocked === undefined ? (
        discover.sent === undefined ? (
          <Described label={`Discover ${noun}`} line={EXPLAIN.discover} />
        ) : (
          "Asked to discover"
        )
      ) : (
        <span className="flex min-w-0 flex-col">
          Discover {noun}
          <span className="text-meta text-muted-foreground">{discover.blocked}</span>
        </span>
      )}
    </Menu.Item>
  );
}

export function TidyItem() {
  const tidy = useContext(TidyContext);
  if (tidy === undefined) return null;
  return (
    <Menu.Item
      data-testid="folded-tidy"
      data-sent={tidy.sent}
      disabled={tidy.blocked !== undefined || tidy.resting}
      aria-description={
        tidy.blocked === undefined && tidy.sent === undefined ? EXPLAIN.tidyUp : undefined
      }
      className={cn(MENU_ITEM, "items-start")}
      onClick={() => void tidy.send()}
    >
      <BroomSparkles aria-hidden className="mt-0.5" />
      {tidy.blocked === undefined ? (
        tidy.sent === undefined ? (
          <Described label="Tidy up" line={EXPLAIN.tidyUp} />
        ) : (
          "Asked to tidy up"
        )
      ) : (
        <span className="flex min-w-0 flex-col">
          Tidy up
          <span className="text-meta text-muted-foreground">{tidy.blocked}</span>
        </span>
      )}
    </Menu.Item>
  );
}

/**
 * Pause or Resume the workspace. A pause that would stop work mid-flight asks first, in the menu:
 * the item says what it stops and the next click pauses.
 */
export function PauseItem({ state }: { state: WorkspaceState }) {
  const { busy, confirm, run } = useWorkspacePause(state);
  const noun = useThreadsWorkspaceNoun().toLowerCase();
  const [confirming, setConfirming] = useState(false);
  if (state.paused !== undefined) {
    return (
      <Menu.Item
        data-testid="folded-pause"
        data-paused=""
        disabled={busy}
        aria-description={EXPLAIN.resume}
        className={cn(MENU_ITEM, "items-start")}
        onClick={() => run(false)}
      >
        <CirclePlay aria-hidden className="mt-0.5" />
        <Described label={`Resume ${noun}`} line={EXPLAIN.resume} />
        <Current>since {pauseClock(state.paused.at)}</Current>
      </Menu.Item>
    );
  }
  if (confirming && confirm !== undefined) {
    return (
      <div data-testid="folded-pause-confirm" className="flex max-w-72 flex-col gap-0.5">
        <p className="px-2 py-1 text-meta text-muted-foreground">{confirm}</p>
        <Menu.Item
          data-testid="folded-pause-confirmed"
          disabled={busy}
          className={MENU_ITEM}
          onClick={() => run(true)}
        >
          <CirclePause aria-hidden />
          Pause {state.workspace.name} anyway
        </Menu.Item>
      </div>
    );
  }
  return (
    <Menu.Item
      data-testid="folded-pause"
      disabled={busy}
      closeOnClick={confirm === undefined}
      aria-description={EXPLAIN.pause}
      className={cn(MENU_ITEM, "items-start")}
      onClick={() => (confirm === undefined ? run(true) : setConfirming(true))}
    >
      <CirclePause aria-hidden className="mt-0.5" />
      <Described
        label={confirm === undefined ? `Pause ${noun}` : `Pause ${noun}…`}
        line={EXPLAIN.pause}
      />
    </Menu.Item>
  );
}

function WorkersItem() {
  const { count } = useWorkersNow();
  return (
    <Menu.Item data-testid="folded-workers" className={MENU_ITEM} onClick={showWorkersTab}>
      <Workflow aria-hidden />
      Workers
      {count > 0 && (
        <span className="text-meta text-muted-foreground tabular-nums">{count} now</span>
      )}
      <Keys id="workers.open" />
    </Menu.Item>
  );
}

function WorkspaceSubmenu({ state, opening }: { state: WorkspaceState; opening: number }) {
  const navigate = useNavigate();
  const workspaceId = state.workspace.id;
  const noun = useThreadsWorkspaceNoun();
  return (
    <Submenu
      label={noun}
      testId="menu-workspace"
      popupTestId="titlebar-menu-workspace"
      popupLabel={state.workspace.name}
      icon={<Network aria-hidden />}
      current={state.workspace.name}
    >
      <TidyItem />
      <DiscoverItem />
      <PauseItem key={`pause-${workspaceId}-${opening}`} state={state} />
      <Menu.Item
        data-testid="menu-memory"
        className={MENU_ITEM}
        onClick={() => void navigate({ to: "/w/$workspaceId/memory", params: { workspaceId } })}
      >
        <Brain aria-hidden />
        Memory
      </Menu.Item>
      <Menu.Item
        data-testid="menu-workspace-settings"
        className={MENU_ITEM}
        onClick={() => openWorkspaceSettings(workspaceId)}
      >
        <Settings2 aria-hidden />
        {noun} settings
      </Menu.Item>
    </Submenu>
  );
}

function ViewSubmenu({ threadId }: { threadId: ThreadId | undefined }) {
  const preset = useLayoutStore((s) => s.grid.preset);
  const touch = useTouch();
  const focusMode = useLayoutStore((s) => s.focusMode);
  const mountedElsewhere = useEmbedShell((s) => s.mounted);
  return (
    <Submenu
      label="View"
      testId="menu-view"
      popupTestId="titlebar-menu-view"
      icon={<PanelsTopLeft aria-hidden />}
    >
      {threadId !== undefined && <ContentsSubmenu threadId={threadId} />}
      {threadId !== undefined && <AllActivityItem threadId={threadId} className={MENU_ITEM} />}
      <ConversationOnlyItem className={MENU_ITEM} />
      <Menu.Item
        data-testid="folded-quiet"
        aria-description={EXPLAIN.quiet}
        className={cn(MENU_ITEM, "items-start")}
        onClick={() => {
          seeTerm("quiet");
          useViewStore.getState().setQuiet(true);
        }}
      >
        <Moon aria-hidden className="mt-0.5" />
        <Described label="Focus" line={EXPLAIN.quiet} />
        <Keys id="view.quiet" />
      </Menu.Item>
      <Menu.Item
        data-testid="folded-focus"
        className={MENU_ITEM}
        onClick={() => useLayoutStore.getState().toggleFocusMode()}
      >
        <Focus aria-hidden />
        {focusMode ? "Show side panels" : "Hide side panels"}
        <Keys id="focus.toggle" />
      </Menu.Item>
      <Menu.Item
        data-testid="menu-history"
        className={MENU_ITEM}
        onClick={() => setTimeout(() => useHistoryStore.getState().toggle())}
      >
        <History aria-hidden />
        History
        <Keys id="history.open" />
      </Menu.Item>
      {!mountedElsewhere && (
        <Menu.Item
          data-testid="menu-companion"
          className={MENU_ITEM}
          onClick={() => useCompanion.getState().setSetupOpen(true)}
        >
          <CircleDot aria-hidden />
          Companion mode…
          <Keys id="view.companion" />
        </Menu.Item>
      )}
      {!touch && SEPARATOR}
      {!touch && (
        <Menu.RadioGroup
          data-testid="folded-layout"
          value={preset}
          onValueChange={(next: GridPreset) => useLayoutStore.getState().setPreset(next)}
        >
          <Menu.GroupLabel className={MENU_LABEL}>Layout</Menu.GroupLabel>
          {GRID_PRESETS.map((value, i) => (
            <Menu.RadioItem
              key={value}
              value={value}
              aria-label={PRESET_LABELS[value]}
              closeOnClick
              className={MENU_ITEM}
            >
              <PresetGlyph preset={value} />
              {PRESET_LABELS[value]}
              <Keys id={`layout.preset${i + 1}`} />
              <Check />
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      )}
    </Submenu>
  );
}

function Check() {
  return (
    <span className="ml-auto flex size-3.5 shrink-0 items-center justify-center pl-0">
      <Menu.RadioItemIndicator>
        <CheckIcon aria-hidden />
      </Menu.RadioItemIndicator>
    </span>
  );
}

function RunScriptSubmenu({ threadId, projectId }: { threadId: ThreadId; projectId: ProjectId }) {
  const scripts = useProjectScripts(projectId).data?.scripts ?? [];
  if (scripts.length === 0) return null;
  return (
    <Submenu
      label="Run script"
      testId="menu-run-script"
      icon={<Play aria-hidden />}
      current={scripts.length}
    >
      <RunScriptMenuItems threadId={threadId} projectId={projectId} itemClassName={MENU_ITEM} />
    </Submenu>
  );
}

function ThreadItems({ threadId, items }: { threadId: ThreadId; items: ReactNode }) {
  const thread = useThreadsStore((s) => s.byId[threadId]?.thread);
  if (thread === undefined) return null;
  const orchestrator = thread.role === "orchestrator";
  return (
    <>
      <Submenu
        label={orchestrator ? "Orchestrator" : "Thread"}
        testId="menu-thread"
        popupTestId="titlebar-menu-thread"
        icon={orchestrator ? <Network aria-hidden /> : <MessageSquare aria-hidden />}
      >
        {items}
      </Submenu>
      {!orchestrator && <RunScriptSubmenu threadId={thread.id} projectId={thread.projectId} />}
    </>
  );
}

const PHONE_MENU =
  "phone:max-w-[calc(100vw-1rem)] phone:[&_[role^=menuitem]]:min-h-11 phone:max-h-[calc(100dvh-5rem)] phone:overflow-y-auto";

function PhonePlaces() {
  const workspaces = useWorkspaces();
  const current = useViewWorkspace();
  const switchTo = useSwitchWorkspace();
  return (
    <>
      <ViewPlaces />
      {workspaces.length > 1 && (
        <Submenu
          label="Switch workspace"
          testId="phone-menu-workspaces"
          popupLabel="Workspaces"
          icon={<Network aria-hidden />}
          current={current?.workspace.name}
        >
          <Menu.RadioGroup
            value={current?.workspace.id ?? ""}
            onValueChange={(id: string) => {
              const picked = workspaces.find((each) => each.workspace.id === id);
              if (picked !== undefined) switchTo(picked.workspace);
            }}
          >
            {workspaces.map((each) => (
              <Menu.RadioItem
                key={each.workspace.id}
                value={each.workspace.id}
                closeOnClick
                className={MENU_ITEM}
              >
                <span className="min-w-0 flex-1 truncate">{each.workspace.name}</span>
                <Check />
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Submenu>
      )}
      {workspaces.length > 0 && SEPARATOR}
    </>
  );
}

function ViewPlaces() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const view = useViewStore((s) => s.view);
  const workspaces = useWorkspaces();
  const current = useViewWorkspace();
  const checked = switcherChecked(view, pathname) ?? "";
  const pickView = (next: AppView) => {
    useViewStore.getState().setView(next);
    if (next === "chat" && !chatRoute(pathname)) {
      void navigate({ to: useViewStore.getState().lastChat ?? "/" });
    }
  };
  if (workspaces.length === 0) return null;
  return (
    <Menu.RadioGroup
      data-testid="phone-menu-view"
      aria-label="Chat or Board"
      value={checked}
      onValueChange={(next: AppView) => pickView(next)}
    >
      <Menu.RadioItem value="chat" closeOnClick className={MENU_ITEM}>
        <MessageSquare aria-hidden />
        Chat
        <Check />
      </Menu.RadioItem>
      <Menu.RadioItem
        value="board"
        closeOnClick
        disabled={current === undefined}
        className={MENU_ITEM}
      >
        <LayoutDashboard aria-hidden />
        Board
        <Check />
      </Menu.RadioItem>
    </Menu.RadioGroup>
  );
}

function PhoneWindowItems() {
  const usage = useGramSettingKept("usage");
  return (
    <>
      {SEPARATOR}
      {usage && <UsageItem />}
      <SettingsItem />
    </>
  );
}

/**
 * What a desktop bar can fold into "…" beyond the thread's: each true where the bar shows it.
 * Folded, it is here in words, where the phone's "…" has it.
 */
export interface TitlebarFolds {
  /** Chat · Board. */
  readonly views: boolean;
  /** Settings, at the bar's left while the overview is hidden. */
  readonly settings: boolean;
  /** The usage meter. */
  readonly usage: boolean;
}

function useFolded(folds: TitlebarFolds | undefined) {
  const fold = useTitlebarSlot((s) => s.fold);
  return {
    views: folds?.views === true && fold >= FOLD_ALL,
    settings: folds?.settings === true && fold >= FOLD_ALL,
    usage: folds?.usage === true && fold >= FOLD_ICONS,
  };
}

function OverflowPortal({
  orchestration,
  thread,
  folds,
  opening,
  returnFocus,
}: {
  orchestration: boolean;
  thread?: { id: ThreadId; items: ReactNode } | undefined;
  folds?: TitlebarFolds | undefined;
  opening: number;
  returnFocus: () => HTMLButtonElement | false | null;
}) {
  const state = useViewWorkspace();
  const folded = useFolded(folds);
  const workspace = orchestration && state !== undefined;
  const phone = usePhone();
  const portal = (
    <Menu.Portal>
      <Menu.Positioner align="end" sideOffset={4} className="isolate z-50 outline-none">
        <Menu.Popup
          data-testid="titlebar-overflow-menu"
          finalFocus={returnFocus}
          className={cn(MENU_POPUP, "w-64", phone && PHONE_MENU)}
        >
          <div data-testid="titlebar-folded" role="group" aria-label="Title bar">
            {phone && <PhonePlaces />}
            {!phone && folded.views && (
              <>
                <ViewPlaces />
                {SEPARATOR}
              </>
            )}
            {thread !== undefined && <ThreadItems threadId={thread.id} items={thread.items} />}
            {workspace && (
              <>
                <WorkersItem />
                <WorkspaceSubmenu key={state.workspace.id} state={state} opening={opening} />
              </>
            )}
            {(thread !== undefined || workspace) && SEPARATOR}
            <ViewSubmenu threadId={thread?.id} />
            {phone && <PhoneWindowItems />}
            {!phone && (folded.usage || folded.settings) && (
              <>
                {SEPARATOR}
                {folded.usage && <UsageItem />}
                {folded.settings && <SettingsItem />}
              </>
            )}
          </div>
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  );
  return workspace ? (
    <TidyScope key={state.workspace.id} state={state}>
      {portal}
    </TidyScope>
  ) : (
    portal
  );
}

function ThreadOverflowPortal({
  threadId,
  orchestration,
  folds,
  opening,
  returnFocus,
}: {
  threadId: ThreadId;
  orchestration: boolean;
  folds?: TitlebarFolds | undefined;
  opening: number;
  returnFocus: () => HTMLButtonElement | false | null;
}) {
  const { items, aside } = useThreadMenu(threadId);
  return (
    <>
      {aside}
      <OverflowPortal
        orchestration={orchestration}
        thread={{ id: threadId, items: items(MENU_ITEM) }}
        folds={folds}
        opening={opening}
        returnFocus={returnFocus}
      />
    </>
  );
}

/** The lazily loaded popup, thread menu dialogs and tidy scope for `TitlebarOverflow`. */
export function TitlebarOverflowPortal({
  orchestration,
  folds,
  opening,
  returnFocus,
}: {
  orchestration: boolean;
  folds?: TitlebarFolds | undefined;
  opening: number;
  returnFocus: () => HTMLButtonElement | false | null;
}) {
  const carried = useTitlebarThread();
  return carried === undefined ? (
    <OverflowPortal
      orchestration={orchestration}
      folds={folds}
      opening={opening}
      returnFocus={returnFocus}
    />
  ) : (
    <ThreadOverflowPortal
      key={carried}
      threadId={carried}
      orchestration={orchestration}
      folds={folds}
      opening={opening}
      returnFocus={returnFocus}
    />
  );
}

/**
 * The bar's one "…", before the panel toggle: the carried thread's menu, the workspace's controls
 * and the window's, each labelled, with its shortcut.
 */
export function TitlebarOverflow({
  orchestration,
  hostPage = false,
  folds,
  className,
}: {
  orchestration: boolean;
  hostPage?: boolean;
  folds?: TitlebarFolds;
  className?: string;
}) {
  const carried = useTitlebarThread();
  const paletteHint = useShortcutHint("palette.open");
  const [opening, setOpening] = useState(0);
  const [hint, setHint] = useState(false);
  const closedAt = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  if (hostPage && carried === undefined) return null;
  const returnFocus = () => {
    const active = document.activeElement;
    const unclaimed =
      active === null || active === document.body || active.closest('[role="menu"]') !== null;
    return unclaimed ? trigger.current : false;
  };
  return (
    <Menu.Root
      onOpenChange={(open) => {
        if (open) {
          setOpening((n) => n + 1);
          setHint(false);
        } else closedAt.current = performance.now();
      }}
    >
      <Tooltip
        open={hint}
        onOpenChange={(open, details) => {
          if (details.reason === "escape-key") details.allowPropagation();
          if (open && details.reason === "trigger-focus") {
            if (performance.now() - closedAt.current < FOCUS_RETURN_MS) return;
          }
          setHint(open);
        }}
      >
        <TooltipTrigger
          render={
            <Menu.Trigger
              ref={trigger}
              data-testid="titlebar-overflow"
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="More"
                  className={cn(
                    "text-muted-foreground data-popup-open:bg-muted data-popup-open:text-foreground",
                    className,
                  )}
                />
              }
            />
          }
        >
          <Ellipsis />
        </TooltipTrigger>
        <TooltipContent side="bottom" className="whitespace-pre-line">
          {`More\nThe thread's, the workspace's and the window's controls${paletteHint === "" ? "" : `\nEvery place and command: ${paletteHint}`}`}
        </TooltipContent>
      </Tooltip>
      <TitlebarOverflowPortal
        orchestration={orchestration}
        folds={folds}
        opening={opening}
        returnFocus={returnFocus}
      />
    </Menu.Root>
  );
}
