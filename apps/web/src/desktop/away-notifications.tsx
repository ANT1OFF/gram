import {
  chimeOf,
  gatherAsksOn,
  helperOn,
  noticeActionsOn,
  workspaceMuted,
  type Settings,
  type WorkspaceId,
} from "@gram/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { useApi } from "@/api/context";
import { showInboxAsk } from "@/inbox/inbox-store";
import type { Api } from "@/api/types";
import { useMountEffect } from "@/lib/effects";
import type { Ask } from "@/orchestration/ask-model";
import {
  askFingerprint,
  checkAwayAction,
  findShownAsk,
  scopedIds,
} from "@/orchestration/ask-actions";
import { holdAnswer } from "@/orchestration/ask-answer";
import { useWorkspaceAsks, type WorkspaceAsks } from "@/orchestration/ask-stack";
import { useServerSettings } from "@/settings-sync/store";
import { useLayoutStore } from "@/stores/layout";
import { useThreadsStore } from "@/stores/threads";

import { buildNotice, buildSummary, SUMMARY_ID, type AwayNotice } from "./away-notice";
import { scheduleChime } from "./chime";
import { interrupts } from "./interrupt-policy";
import { presence as windowPresence, usePresent, type Presence } from "./presence";

const STARTUP_GRACE_MS = 5_000;
const TITLE_TIMEOUT_MS = 4_000;
const SEEN_LIMIT = 5_000;

const toast = (title: string, body: string) =>
  useThreadsStore.getState().applyEvent({ type: "notify", kind: "info", title, body });

const notifies = (settings: Settings | undefined, workspaceId: WorkspaceId): settings is Settings =>
  settings !== undefined &&
  settings.notifications.native !== false &&
  !workspaceMuted(settings, workspaceId) &&
  interrupts("ask");

const helperTitle = async (api: Api, ask: Ask, settings: Settings) => {
  const entry = ask.group?.entries[0];
  if (entry === undefined || !helperOn(settings, "notice")) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), TITLE_TIMEOUT_MS);
  });
  try {
    const title = await Promise.race([
      api.requestNoticeTitle(entry.threadId, entry.request.id, ask.count),
      late,
    ]);
    return title ?? undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
};

/** Raises, takes back and answers asks' desktop notifications. Mounted only in the desktop shell. */
export function AwayNotifications({
  graceMs = STARTUP_GRACE_MS,
  presence = windowPresence(),
}: {
  /** Asks open this long after mount are the stack's; a test can shorten it. */
  graceMs?: number;
  /**
   * Whether the person is in the window. Asks that come while they are wait, and are raised if
   * they leave without touching the window again.
   */
  presence?: Presence;
} = {}) {
  const all = useWorkspaceAsks();
  const settings = useServerSettings((s) => s.settings);
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const latest = useRef(all);
  const mountedAt = useRef<number | undefined>(undefined);
  const seen = useRef(new Set<string>());
  const heldSince = useRef(new Map<string, number>());
  const present = usePresent(presence);
  const live = useRef(new Map<string, AwayNotice>());
  const gathered = useRef(new Map<string, AwayNotice>());

  useMountEffect(() => {
    mountedAt.current = performance.now();
  });

  useEffect(() => {
    latest.current = all;
    const bridge = window.gram;
    if (!bridge) return;
    for (const [id, notice] of live.current) {
      if (findShownAsk(all, notice) !== undefined) continue;
      live.current.delete(id);
      bridge.withdrawNotification?.(id);
    }
    if (gathered.current.size > 0) {
      for (const [id, notice] of gathered.current) {
        if (findShownAsk(all, notice) === undefined) gathered.current.delete(id);
      }
      if (gathered.current.size === 0) bridge.withdrawNotification?.(SUMMARY_ID);
    }
    const at = performance.now();
    const quiet = at - (mountedAt.current ?? 0) < graceMs;
    const leftAt = presence.lastInputAt();
    for (const workspace of all) {
      for (const ask of workspace.asks) {
        const ids = scopedIds(ask, workspace.workspaceId);
        const fresh = ids.some((id) => !seen.current.has(id));
        const missed = !present && ids.some((id) => (heldSince.current.get(id) ?? -1) >= leftAt);
        for (const id of ids) seen.current.add(id);
        if (quiet || !(fresh || missed)) continue;
        if (present) {
          for (const id of ids) heldSince.current.set(id, at);
          continue;
        }
        if (!notifies(settings, workspace.workspaceId)) continue;
        void raise(ask, workspace);
      }
    }
    if (!present) heldSince.current.clear();
    if (seen.current.size > SEEN_LIMIT) {
      const keep = new Set(
        all.flatMap((workspace) =>
          workspace.asks.flatMap((ask) => scopedIds(ask, workspace.workspaceId)),
        ),
      );
      seen.current = new Set([...seen.current].filter((id) => keep.has(id)));
      for (const id of heldSince.current.keys()) if (!keep.has(id)) heldSince.current.delete(id);
    }

    async function raise(ask: Ask, workspace: WorkspaceAsks) {
      const before = useServerSettings.getState().settings;
      if (before === undefined) return;
      const shown = {
        workspaceId: workspace.workspaceId,
        askKey: ask.key,
        fingerprint: askFingerprint(ask),
      };
      const title = await helperTitle(api, ask, before);
      const now = findShownAsk(latest.current, shown);
      const prefs = useServerSettings.getState().settings;
      if (now === undefined || presence.present() || !notifies(prefs, workspace.workspaceId))
        return;
      const notice = buildNotice({
        ask: now.ask,
        workspaceId: workspace.workspaceId,
        workspaceName: workspace.name,
        orchestratorThreadId: workspace.orchestratorThreadId,
        title,
        actions: noticeActionsOn(prefs),
      });
      if (live.current.has(notice.id) || gathered.current.has(notice.id)) return;
      if (gatherAsksOn(prefs) && live.current.size + gathered.current.size > 0) {
        const first = gathered.current.size === 0;
        for (const [id, single] of live.current) {
          gathered.current.set(id, single);
          window.gram?.withdrawNotification?.(id);
        }
        live.current.clear();
        gathered.current.set(notice.id, notice);
        const summary = buildSummary([...gathered.current.values()]);
        window.gram?.withdrawNotification?.(SUMMARY_ID);
        window.gram?.notify({
          id: SUMMARY_ID,
          title: summary.title,
          subtitle: summary.subtitle,
          body: summary.body,
          ...(summary.openThreadId === undefined ? {} : { threadId: summary.openThreadId }),
        });
        if (first) scheduleChime(chimeOf(prefs.notifications));
        return;
      }
      live.current.set(notice.id, notice);
      window.gram?.notify({
        id: notice.id,
        title: notice.title,
        subtitle: notice.subtitle,
        body: notice.body,
        ...(notice.button === undefined ? {} : { actions: [notice.button.label] }),
        ...(notice.openThreadId === undefined ? {} : { threadId: notice.openThreadId }),
      });
      scheduleChime(chimeOf(prefs.notifications));
    }
  }, [all, settings, api, graceMs, present, presence]);

  useEffect(() => {
    const bridge = window.gram;
    if (!bridge?.onNotificationAction) return;
    const open = (notice: AwayNotice) => {
      const threadId = notice.openThreadId;
      if (threadId !== undefined) {
        useLayoutStore.getState().openThread(threadId);
        void navigate({ to: "/t/$threadId", params: { threadId } });
      }
      if (findShownAsk(latest.current, notice) !== undefined) showInboxAsk(notice.askKey);
    };
    return bridge.onNotificationAction(({ id, action }) => {
      if (id === SUMMARY_ID) {
        const waiting = [...gathered.current.values()].find(
          (each) => findShownAsk(latest.current, each) !== undefined,
        );
        gathered.current.clear();
        if (waiting !== undefined) open(waiting);
        return;
      }
      const notice = live.current.get(id);
      if (notice === undefined) return;
      live.current.delete(id);
      if (action === "open") return open(notice);
      const checked = action === 0 ? checkAwayAction(latest.current, notice) : undefined;
      const prefs = useServerSettings.getState().settings;
      if (
        checked === undefined ||
        prefs === undefined ||
        !noticeActionsOn(prefs) ||
        !notifies(prefs, checked.workspace.workspaceId)
      ) {
        toast("Nothing sent", "That ask changed or was answered. Open Gram to see it.");
        return;
      }
      holdAnswer(api, checked.ask, checked.done, checked.action, (workspaceId) => {
        void queryClient.invalidateQueries({ queryKey: ["memory", workspaceId] });
      });
    });
  }, [api, navigate, queryClient]);

  return null;
}
