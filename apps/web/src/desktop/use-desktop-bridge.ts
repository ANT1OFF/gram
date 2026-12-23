import { chimeOf, ThreadId, workspaceMuted, type DesktopMenuAction } from "@gram/contracts";
import { useCompanion } from "@/companion/companion-store";
import { desktopCompanion } from "@/companion/desktop-companion";
import { isTranslucentLook, PRESET_PALETTES, resolvePalette } from "@gram/themes";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useEffect } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { useBindingsStore } from "@/keyboard/bindings-store";
import { isMac } from "@/keyboard/registry";
import { useSubscription } from "@/lib/effects";
import { copyText } from "@/settings/copy-text";
import { useOpenSettings } from "@/settings/open-settings";
import { useServerSettings } from "@/settings-sync/store";
import { loadWhatsNew } from "@/whats-new";
import { useWhatsNewDialog } from "@/whats-new/whats-new-dialog";
import { needsYouCount, useDerivedAsks } from "@/orchestration/needs-you-store";
import { ownsCiFailure } from "@/sidebar/attention";
import { nextNeedsYou } from "@/sidebar/grouping";
import { focusPaneComposer } from "@/shell/pane-focus";
import { useReportIssueDialog } from "@/report-issue/report-issue-dialog";
import { useLayoutStore } from "@/stores/layout";
import { useThreadDialogs } from "@/thread/thread-dialogs-store";

import { scheduleChime } from "./chime";
import { awayEventOf, interrupts } from "./interrupt-policy";
import { menuShortcuts } from "./menu-shortcuts";
import { presence } from "./presence";
import { vibrancyAttribute } from "./vibrancy";
import { watchWindowLights } from "./window-lights";
import { windowZoomStep } from "./window-zoom-keys";
import { startNewTask } from "@/shell/new-task";
import { useThreadsStore } from "@/stores/threads";
import { themeStore } from "@/theme/store";
import { systemSource } from "@/theme/system";
import { resolveMode } from "@/theme/theme";

const isThreadId = Schema.is(ThreadId);

type Notify = ReturnType<typeof useThreadsStore.getState>["notifications"][number];

const toast = (title: string, body: string) =>
  useThreadsStore.getState().applyEvent({ type: "notify", kind: "info", title, body });

/**
 * Wires the Electron preload bridge: menu commands, the needs-you badge, native notifications while
 * the person isn't in the window (see `isPresent`), and the title bar / vibrancy following the theme. A no-op in a browser,
 * where `window.gram` is absent.
 */
export function useDesktopBridge() {
  const navigate = useNavigate();
  const openSettings = useOpenSettings();
  const api = useApi();

  useEffect(() => {
    const bridge = window.gram;
    if (!bridge) return;

    const onMenu = (action: DesktopMenuAction) => {
      switch (action) {
        case "newThread":
          startNewTask((to) => void navigate({ to }));
          return;
        case "palette": {
          const { paletteOpen, openPalette, closePalette } = useLayoutStore.getState();
          if (paletteOpen) closePalette();
          else openPalette();
          return;
        }
        case "settings":
          openSettings();
          return;
        case "closePane": {
          const { grid, closePane } = useLayoutStore.getState();
          const othersShown = grid.panes.some((id, i) => id !== null && i !== grid.focused);
          if (othersShown) {
            closePane(grid.focused);
            focusPaneComposer(useLayoutStore.getState().grid.focused, {
              always: true,
            });
          } else void navigate({ to: "/" });
          return;
        }
        case "closeThread": {
          const { grid } = useLayoutStore.getState();
          const threadId = grid.panes[grid.focused];
          if (threadId) useThreadDialogs.getState().open({ kind: "close", threadId });
          return;
        }
        case "closeAllThreads":
          useThreadDialogs.getState().open({ kind: "closeAll" });
          return;
        case "whatsNew":
          loadWhatsNew()
            .then((releases) => useWhatsNewDialog.getState().show(releases))
            .catch((error: unknown) => console.error("what's new: load the highlights", error));
          return;
        case "shortcuts":
          useLayoutStore.getState().setOverlayOpen(true);
          return;
        case "openLogsFolder":
          void api
            .openLogsFolder()
            .catch((error: unknown) => toast("Couldn't open the logs folder", errorMessage(error)));
          return;
        case "copyDiagnostics":
          void api
            .diagnosticsReport()
            .then((report) => copyText(report.text))
            .then(
              () =>
                toast(
                  "Diagnostics copied",
                  "Review them before sharing: paths can include project names.",
                ),
              (error: unknown) => toast("Couldn't copy diagnostics", errorMessage(error)),
            );
          return;
        case "reportIssue": {
          const { grid } = useLayoutStore.getState();
          useReportIssueDialog.getState().show(grid.panes[grid.focused] ?? undefined);
          return;
        }
        case "newWindow":
          return;
      }
    };

    let badge = -1;
    const syncBadge = () => {
      const count = needsYouCount();
      if (count === badge) return;
      badge = count;
      bridge.setBadge(count);
    };

    syncBadge();
    const unsubscribeBadge = useDerivedAsks.subscribe((state, prev) => {
      if (state.needsYou !== prev.needsYou) syncBadge();
    });
    let heldWhileHere: Array<{ readonly notice: Notify; readonly at: number }> = [];
    const raise = (notices: readonly Notify[]) => {
      const prefs = useServerSettings.getState().settings?.notifications;
      const notifyAbout = prefs?.notifyAbout;
      let fresh = false;
      const byId = useThreadsStore.getState().byId;
      for (const n of notices) {
        if (!interrupts(awayEventOf(n), notifyAbout)) continue;
        if (
          n.ciFailure !== undefined &&
          n.threadId !== undefined &&
          byId[n.threadId] !== undefined &&
          ownsCiFailure(byId[n.threadId]!, n.ciFailure)
        )
          continue;
        const workspaceId =
          n.threadId === undefined ? undefined : byId[n.threadId]?.thread.workspaceId;
        const settings = useServerSettings.getState().settings;
        if (workspaceId !== undefined && settings && workspaceMuted(settings, workspaceId))
          continue;
        fresh = true;
        if (prefs?.native === false) continue;
        bridge.notify({
          title: n.title,
          body: n.body ?? "",
          ...(n.threadId ? { threadId: n.threadId } : {}),
        });
      }
      if (fresh && prefs) scheduleChime(chimeOf(prefs));
    };
    const unsubscribeThreads = useThreadsStore.subscribe((state, prev) => {
      if (state.notifications === prev.notifications) return;
      const known = new Set(prev.notifications);
      const arrived = state.notifications.filter((n) => !known.has(n));
      if (arrived.length === 0) return;
      if (!presence().present()) return raise(arrived);
      const at = performance.now();
      const open = new Set(state.notifications);
      heldWhileHere = [
        ...heldWhileHere.filter((each) => open.has(each.notice)),
        ...arrived.map((notice) => ({ notice, at })),
      ];
    });
    const unsubscribePresence = presence().subscribe(() => {
      if (presence().present()) return;
      const leftAt = presence().lastInputAt();
      const open = new Set(useThreadsStore.getState().notifications);
      const missed = heldWhileHere.filter((each) => each.at >= leftAt && open.has(each.notice));
      heldWhileHere = [];
      raise(missed.map((each) => each.notice));
    });

    let chrome = "";
    const syncChrome = () => {
      const state = themeStore.getState();
      const mode = resolveMode(state.mode, systemSource.get().prefersDark);
      const palette = resolvePalette(
        [...PRESET_PALETTES, ...state.customPalettes],
        state.palette,
        mode,
      );
      const key = `${palette?.id}|${mode}|${state.look}`;
      if (key === chrome) return;
      chrome = key;
      if (palette) {
        bridge.setTitleBarTheme({
          background: palette.seeds.surface,
          foreground: palette.seeds.text,
          mode,
        });
      }
      bridge.setVibrancy(isTranslucentLook(state.look));
      const vibrancy = vibrancyAttribute(
        state.look,
        bridge.platform !== "linux",
        window.matchMedia?.("(prefers-reduced-transparency: reduce)").matches ?? false,
      );
      if (vibrancy) document.documentElement.dataset["vibrancy"] = vibrancy;
      else delete document.documentElement.dataset["vibrancy"];
    };

    syncBadge();
    syncChrome();
    const unsubscribeTheme = themeStore.subscribe(syncChrome);
    const unsubscribeSystem = systemSource.subscribe(syncChrome);
    const offMenu = bridge.onMenu(onMenu);
    const onZoomKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || bridge.zoom === undefined) return;
      const step = windowZoomStep(event, isMac());
      if (step === undefined) return;
      event.preventDefault();
      bridge.zoom(step);
    };
    window.addEventListener("keydown", onZoomKey);
    const offClick = bridge.onNotificationClick((threadId) => {
      const target =
        threadId === null
          ? nextNeedsYou(Object.values(useThreadsStore.getState().byId), undefined)
          : isThreadId(threadId)
            ? threadId
            : undefined;
      const companion = desktopCompanion();
      if (companion !== undefined && !companion.isWindow && useCompanion.getState().on)
        void companion.close();
      if (target) void navigate({ to: "/t/$threadId", params: { threadId: target } });
    });

    return () => {
      unsubscribeBadge();
      unsubscribeThreads();
      unsubscribePresence();
      unsubscribeTheme();
      unsubscribeSystem();
      offMenu();
      offClick();
      window.removeEventListener("keydown", onZoomKey);
    };
  }, [navigate, openSettings, api]);

  useSubscription(() => {
    const bridge = window.gram ?? window.gramHostedSite?.window;
    if (!bridge) return;
    return watchWindowLights(bridge);
  }, []);

  useSubscription(() => {
    const bridge = window.gram;
    if (!bridge?.setMenuShortcuts) return;
    const sync = () =>
      bridge.setMenuShortcuts?.(menuShortcuts(useBindingsStore.getState().overrides));
    sync();
    return useBindingsStore.subscribe(sync);
  }, []);
}
