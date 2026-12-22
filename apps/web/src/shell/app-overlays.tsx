import { lazy, Suspense } from "react";

import { useCompanion } from "@/companion/companion-store";
import { AwayNotifications } from "@/desktop/away-notifications";
import { HistoryView } from "@/history/history-view";
import { InboxView } from "@/inbox/inbox-view";
import { LinkQuestion } from "@/links/link-dialog";
import { FeatureSheet } from "@/orchestration/feature-sheet-dialog";
import { FreshSessionDialog } from "@/orchestration/fresh-session";
import { PeekSheet } from "@/orchestration/peek-sheet";
import { ShipSheet } from "@/orchestration/work-ship-sheet";
import { CommandPalette } from "@/palette/command-palette";
import { ReportIssueDialog } from "@/report-issue/report-issue-dialog";
import { WorkspaceSheet } from "@/settings/workspace-sheet";
import { SessionExpiredScreen } from "@/shell/session-expired";
import { ShortcutOverlay } from "@/shell/shortcut-overlay";
import { ThreadSwitcher } from "@/shell/thread-switcher";
import { Toasts } from "@/shell/toasts";
import { ThreadDialogs } from "@/thread/thread-dialogs";
import { NeedsYouShortcut } from "@/views/view-frame";
import { WhatsNewDialog } from "@/whats-new/whats-new-dialog";

const CompanionSetup = lazy(() =>
  import("@/companion/companion-setup").then((m) => ({ default: m.CompanionSetup })),
);

function CompanionSetupWhenOpen() {
  const open = useCompanion((s) => s.setupOpen);
  return open ? (
    <Suspense fallback={null}>
      <CompanionSetup />
    </Suspense>
  ) : null;
}

/**
 * What opens over the shell from anywhere: the palette, dialogs, sheets, toasts and the
 * session-expired screen, in the order they stack.
 */
export function AppOverlays() {
  return (
    <>
      <NeedsYouShortcut />
      <CommandPalette />
      <ThreadDialogs />
      <FreshSessionDialog />
      <ThreadSwitcher />
      <HistoryView />
      <InboxView />
      <WorkspaceSheet />
      <ShipSheet />
      <FeatureSheet />
      <PeekSheet />
      <WhatsNewDialog />
      <ReportIssueDialog />
      <ShortcutOverlay />
      <LinkQuestion />
      <CompanionSetupWhenOpen />
      <Toasts />
      {typeof window !== "undefined" && window.gram?.onNotificationAction !== undefined && (
        <AwayNotifications />
      )}
      <SessionExpiredScreen />
    </>
  );
}
