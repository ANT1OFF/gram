import {
  Focus,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
} from "lucide-react";
import { useState } from "react";

import { CompanionButton } from "@/companion/companion-button";
import { preloadRightPanel } from "@/components/right-panel";
import { InboxButton } from "@/inbox/inbox-button";
import { LaunchIssuesChip } from "@/launch-checks/banner";
import { TitlebarOpenBeside } from "@/orchestration/worker-header";
import { SideChatToggle } from "@/side-chat/side-chat-toggle";
import { usePhone } from "@/lib/use-phone";
import { cn } from "@/lib/utils";
import { useHostedRowShown } from "@/orchestration/hosted-workspace-rows";
import { TitlebarShip } from "@/orchestration/work-lazy";
import { TitlebarPause } from "@/orchestration/workspace-pause-button";
import { HostedMark } from "@/thread/machine-marker";
import { FakeAgentBadge } from "@/shell/fake-agent-badge";
import { Foldable } from "@/shell/foldable";
import { PhoneMenuButton } from "@/shell/phone-drawer";
import { ROUND } from "@/shell/phone-button-style";
import { useHostAttention } from "@/embed/attention";
import {
  useEmbedShell,
  useGramSettingKept,
  useHostFrame,
  useHostPage,
  useRoomySidebar,
} from "@/embed/store";
import { PhoneTitle } from "@/shell/phone-title";
import { ShellToggle } from "@/shell/shell-toggle";
import { TitlebarOverflow } from "@/shell/titlebar-overflow";
import {
  FOLD_ALL,
  FOLD_ICONS,
  FOLD_VIEW,
  useRouteModel,
  useSoloRoute,
  useTitlebarFold,
  useTitlebarSlot,
  useTitlebarThread,
} from "@/shell/titlebar-slot";
import { SettingsTitle } from "@/shell/settings-title";
import { EmbedWorkspaceAction, PrivateScreenChip } from "@/shell/titlebar-late";
import { EmbedPageTitle, EmbedSwitcher, useEmbedPageTitle } from "@/embed/slots";
import { TitlebarPath, TitlebarPathViews, usePathBar } from "@/shell/titlebar-path";
import { TopLeftNav } from "@/shell/top-left-nav";
import { UsageMeter } from "@/shell/usage-meter";
import { WorkspaceSwitcher } from "@/shell/workspace-switcher";
import { useBeforeSetup } from "@/welcome/welcome-state";
import { useLayoutStore } from "@/stores/layout";
import { toggleOverviewSidebar } from "@/views/shell-layout";

function FocusModeToggle() {
  const focusMode = useLayoutStore((s) => s.focusMode);
  const toggleFocusMode = useLayoutStore((s) => s.toggleFocusMode);
  return (
    <ShellToggle
      icon={Focus}
      label={focusMode ? "Show side panels" : "Hide side panels"}
      shortcutId="focus.toggle"
      pressed={focusMode}
      testId="titlebar-focus"
      onClick={toggleFocusMode}
    />
  );
}

const CLUSTER_GAP = "ml-3 @max-2xl/titlebar:ml-1";

/**
 * The chat column's title bar, icon-only and few: the workspace and its views, the thread's header
 * in the slot, then what wants your attention (the Inbox while no column to
 * the left shows the needs-you pill, a setup problem folded from its banner, a paused workspace,
 * and the thread's agent's usage), one "…" with
 * everything else in words, and the panel. Narrow, what the slot carries folds into "…" too, then
 * the icons that have an item there (Show activity, usage), and last Settings,
 * so nothing runs over anything at the chat's narrowest. Each destination has one entry here or in
 * the sidebar, never both. A bar that starts as a path (`usePathBar`) has the side chat and Hide side
 * panels in "…" at every width, and keeps the button only while the panels are hidden.
 */
export function ShellTitlebar({
  sidebarShown,
  navAway,
  needsYouPill,
  settings,
  compactRail,
  panelShown,
  panelOffered,
  panelLeft,
}: {
  /** The overview, open or compact, is to the bar's left. */
  sidebarShown: boolean;
  /**
   * The main navigation is a dock, or a sidebar that hides when not in use: no Show sidebar or
   * Settings here, which it carries itself. The hidden sidebar carries the app's switcher too.
   */
  navAway?: "dock" | "sidebar" | undefined;
  /** The column to the bar's left (the overview, or Settings' sections) shows the needs-you pill. */
  needsYouPill: boolean;
  /** Settings is open: Back and its name in place of the workspace and its views. */
  settings: boolean;
  /** The overview is the compact rail. */
  compactRail: boolean;
  /** The right panel is shown. */
  panelShown: boolean;
  /** The app in front of Gram offers the right panel on this page: its toggle shows. */
  panelOffered: boolean;
  /** `panel.side` puts the panel on the left. */
  panelLeft: boolean;
}) {
  const switcherInTitlebar = useEmbedShell((s) => s.sidebar.switcher === "titlebar");
  const mountedElsewhere = useEmbedShell((s) => s.mounted);
  const togglePanel = useLayoutStore((s) => s.togglePanel);
  const beforeSetup = useBeforeSetup();
  const barThreadId = useTitlebarThread();
  const barThread = barThreadId !== undefined;
  const carried = barThread;
  const soloRoute = useSoloRoute();
  const soloBar = barThread && soloRoute;
  const activeModel = useRouteModel();
  const setTitlebarSlot = useTitlebarSlot((s) => s.setSlot);
  const fold = useTitlebarSlot((s) => s.fold);
  const folded = fold > 0;
  const [titlebar, setTitlebar] = useState<HTMLDivElement | null>(null);
  useTitlebarFold(titlebar);

  const titlebarAtEdge = panelLeft || !panelShown;
  const phone = usePhone();
  const hostedShown = useHostedRowShown();
  const embedTitle = useEmbedPageTitle() ?? hostedShown?.name;
  const roomy = useRoomySidebar();
  const host = useHostAttention();
  const frame = useHostFrame();
  const pathBar = usePathBar();
  const focusMode = useLayoutStore((s) => s.focusMode);
  const usageKept = useGramSettingKept("usage");
  const hostSettings = useEmbedShell(
    (s) => s.settings.gram !== undefined || (s.settings.pages?.length ?? 0) > 0,
  );
  const hostPage = useHostPage() || (settings && hostSettings);

  const besideHost = frame !== undefined && frame.navigationWidth > 0;

  if (phone && roomy) {
    return (
      <div
        ref={setTitlebar}
        data-surface="titlebar"
        data-testid="shell-titlebar"
        data-phone=""
        data-look="roomy"
        data-solo-thread={soloBar || undefined}
        data-carries={barThread ? "thread" : undefined}
        data-folded={folded || undefined}
        data-fold={fold || undefined}
        className="relative flex h-17 shrink-0 items-center gap-2 bg-transparent! px-3 pl-[max(--spacing(3),var(--window-lights-inset))] [backdrop-filter:none]!"
      >
        {settings ? (
          <div className="flex min-w-0 flex-1 items-center [&_button]:size-11">
            <SettingsTitle />
          </div>
        ) : (
          <>
            <PhoneMenuButton />
            <PhoneTitle centred />
          </>
        )}
        <div ref={setTitlebarSlot} data-testid="titlebar-slot" hidden />
        {host === undefined && (
          <div
            role="group"
            aria-label="Attention"
            data-testid="titlebar-attention"
            className="flex shrink-0 items-center [&_[data-testid=inbox-button-dot]]:top-2.5 [&_[data-testid=inbox-button-dot]]:right-2.5 [&_button]:size-11"
          >
            <InboxButton />
          </div>
        )}
        {!settings && <EmbedWorkspaceAction placement="phone" />}
        <div className="shrink-0 [&_button]:size-11">
          <FocusModeToggle />
        </div>
        <TitlebarOverflow orchestration={!soloBar} hostPage={hostPage} className={ROUND} />
      </div>
    );
  }

  if (phone) {
    return (
      <div
        ref={setTitlebar}
        data-surface="titlebar"
        data-testid="shell-titlebar"
        data-phone=""
        data-solo-thread={soloBar || undefined}
        data-carries={barThread ? "thread" : undefined}
        data-folded={folded || undefined}
        data-fold={fold || undefined}
        className="relative flex h-14 shrink-0 items-center gap-1 border-b border-border px-1 pl-[max(--spacing(1),var(--window-lights-inset))]"
      >
        {settings ? (
          <div className="flex min-w-0 flex-1 items-center [&_button]:size-11">
            <SettingsTitle />
          </div>
        ) : (
          <>
            <PhoneMenuButton />
            <PhoneTitle className="pl-1" />
          </>
        )}
        <div ref={setTitlebarSlot} data-testid="titlebar-slot" hidden />
        <div
          role="group"
          aria-label="Attention"
          data-testid="titlebar-attention"
          className="flex shrink-0 items-center [&_[data-testid=inbox-button-dot]]:top-2.5 [&_[data-testid=inbox-button-dot]]:right-2.5 [&_button]:size-11"
        >
          <InboxButton />
        </div>
        {!settings && <EmbedWorkspaceAction placement="phone" />}
        <div className="shrink-0 [&_button]:size-11">
          <FocusModeToggle />
        </div>
        <TitlebarOverflow
          orchestration={!soloBar && hostedShown === undefined}
          hostPage={hostPage}
          className="size-11 shrink-0"
        />
      </div>
    );
  }

  return (
    <div
      ref={setTitlebar}
      data-surface="titlebar"
      data-testid="shell-titlebar"
      data-solo-thread={soloBar || undefined}
      data-carries={barThread ? "thread" : undefined}
      data-folded={folded || undefined}
      data-fold={fold || undefined}
      className={cn(
        "@container/titlebar relative flex h-(--titlebar-height) shrink-0 items-center justify-end gap-1 border-b border-border px-2 [-webkit-app-region:drag]",
        "my-(--sidebar-inset) mr-(--sidebar-inset) rounded-(--sidebar-radius) border-x-(length:--sidebar-edge) border-t-(length:--sidebar-edge) border-x-sidebar-divider border-t-sidebar-divider",
        !sidebarShown && "ml-(--sidebar-inset)",
        titlebarAtEdge && "pr-[calc(var(--window-controls-inset)+--spacing(2))]",
        !sidebarShown && !besideHost && "pl-[max(--spacing(2),var(--window-lights-inset))]",
        compactRail && "pl-[max(--spacing(2),calc(var(--window-lights-inset)-60px+--spacing(1)))]",
      )}
    >
      {settings ? (
        <div className="mr-auto flex min-w-0 items-center">
          <SettingsTitle />
        </div>
      ) : (
        <div className={cn("mr-auto flex min-w-0 items-center gap-1", carried && "flex-1")}>
          {!sidebarShown && navAway === undefined && !besideHost && (
            <ShellToggle
              icon={PanelLeftOpen}
              label="Show sidebar"
              shortcutId="sidebar.toggle"
              testId="overview-show"
              onClick={toggleOverviewSidebar}
            />
          )}
          {!sidebarShown && navAway === undefined && frame === undefined && (
            <Foldable level={FOLD_ALL} gap={4}>
              <TopLeftNav className="mr-2" />
            </Foldable>
          )}
          {(switcherInTitlebar ||
            (!sidebarShown && navAway !== "sidebar" && frame === undefined)) && (
            <EmbedSwitcher placement="titlebar" />
          )}
          {embedTitle !== undefined && <EmbedPageTitle key={embedTitle} title={embedTitle} />}
          {hostedShown !== undefined && (
            <span title={`On ${hostedShown.server}`} className="flex shrink-0 items-center">
              <HostedMark hosted={{ name: hostedShown.server }} />
            </span>
          )}
          {embedTitle === undefined && pathBar && (
            <TitlebarPath solo={soloBar} narrow={carried && folded} />
          )}
          {embedTitle === undefined && !pathBar && (
            <WorkspaceSwitcher
              className={cn(
                "shrink-0 [-webkit-app-region:no-drag]",
                carried && !folded && "@max-2xl/titlebar:max-w-28",
                folded && "max-w-20",
                fold === FOLD_ALL && "max-w-16 px-1",
              )}
            />
          )}
          {embedTitle === undefined && !soloBar && !pathBar && (
            <FakeAgentBadge className="[-webkit-app-region:no-drag]" />
          )}
          <div
            ref={setTitlebarSlot}
            data-testid="titlebar-slot"
            className={cn("flex min-w-0 self-stretch", carried && "flex-1")}
          />
        </div>
      )}
      {embedTitle === undefined && pathBar && !settings && <TitlebarPathViews solo={soloBar} />}
      {carried && !settings && (
        <span
          aria-hidden
          data-testid="titlebar-divider"
          className="mx-1 h-4 w-px shrink-0 bg-border"
        />
      )}
      {!settings && <TitlebarShip className="mr-1 [-webkit-app-region:no-drag]" />}
      <div
        role="group"
        aria-label="Attention"
        data-testid="titlebar-attention"
        className="flex shrink-0 items-center gap-0.5"
      >
        {(!needsYouPill || beforeSetup) && <InboxButton />}
        {!settings && <EmbedWorkspaceAction placement="titlebar" />}
        <LaunchIssuesChip className="[-webkit-app-region:no-drag]" />
        <PrivateScreenChip className="[-webkit-app-region:no-drag]" />
        {!soloBar && !settings && hostedShown === undefined && (
          <TitlebarPause className="[-webkit-app-region:no-drag]" />
        )}
        {!settings && !beforeSetup && !mountedElsewhere && (
          <Foldable level={FOLD_ICONS} gap={2}>
            <CompanionButton className="[-webkit-app-region:no-drag]" />
          </Foldable>
        )}
        {!beforeSetup && usageKept && (
          <Foldable level={FOLD_ICONS} gap={2}>
            <UsageMeter
              model={settings ? undefined : activeModel}
              className="[-webkit-app-region:no-drag]"
              iconOnly
            />
          </Foldable>
        )}
      </div>
      <div
        role="group"
        aria-label="View"
        data-testid="titlebar-view"
        className={cn("flex shrink-0 items-center gap-0.5", CLUSTER_GAP)}
      >
        <TitlebarOverflow
          orchestration={!soloBar && hostedShown === undefined}
          hostPage={hostPage}
          folds={{
            settings: !settings && !sidebarShown && navAway === undefined && frame === undefined,
            usage: !beforeSetup && usageKept,
            sideChat: !settings && panelOffered ? barThreadId : undefined,
            view: pathBar,
          }}
          className="[-webkit-app-region:no-drag]"
        />
      </div>
      <div
        role="group"
        aria-label="Panels"
        data-testid="titlebar-panels"
        onPointerEnter={() => {
          if (!panelShown) void preloadRightPanel();
        }}
        onFocus={() => {
          if (!panelShown) void preloadRightPanel();
        }}
        className="ml-1 flex shrink-0 items-center gap-0.5"
      >
        {!settings && <TitlebarOpenBeside threadId={barThreadId} />}
        {!settings && !pathBar && panelOffered && (
          <Foldable level={FOLD_VIEW} gap={2}>
            <SideChatToggle threadId={barThreadId} />
          </Foldable>
        )}
        {(!pathBar || focusMode) && <FocusModeToggle />}
        {panelOffered && (
          <ShellToggle
            icon={
              panelShown
                ? panelLeft
                  ? PanelLeftClose
                  : PanelRightClose
                : panelLeft
                  ? PanelLeftOpen
                  : PanelRightOpen
            }
            label={panelShown ? "Hide right panel" : "Show right panel"}
            shortcutId="panel.toggle"
            pressed={panelShown}
            onClick={togglePanel}
          />
        )}
      </div>
    </div>
  );
}
