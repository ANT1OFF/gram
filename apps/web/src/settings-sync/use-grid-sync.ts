import { ThreadId } from "@gram/contracts";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useEffect, useRef } from "react";

import { useApi } from "@/api/context";
import { isNotImplemented } from "@/api/errors";
import { currentWindow } from "@/desktop/window-identity";
import { useEmbedShell, useHostHome } from "@/embed/store";
import { useLayoutStore } from "@/stores/layout";
import { useThreadsStore } from "@/stores/threads";

import { gridLayout, restoreGrid } from "./mapping";
import { useServerSettings } from "./store";

const isThreadId = Schema.is(ThreadId);

const PERSIST_DEBOUNCE_MS = 500;
const SINGLE_PANE_PERSIST_DEBOUNCE_MS = 5_000;

/**
 * Restores the saved pane grid once per launch and saves changes.
 * The primary window keeps its grid in `Settings.layout.grid`; another desktop window keeps its own
 * in the shell, restored with the window; another browser tab starts empty and saves nothing.
 *
 * The grid is a person's own setting: on a server people sign in to through a proxy, each reads
 * and saves their own, so a tab mounted by an app in front of Gram restores and saves it too. Where
 * that app has its own home at `/`, a launch there stays home: the saved focus is not opened over
 * it.
 */
export function useGridSync() {
  const api = useApi();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { threadId } = useParams({ strict: false });
  const routeThread = isThreadId(threadId) ? threadId : undefined;
  const settings = useServerSettings((s) => s.settings);
  const ready = useThreadsStore((s) => s.ready);
  const grid = useLayoutStore((s) => s.grid);
  const restored = useRef(false);
  const persisted = useRef<string | undefined>(undefined);
  const persistedPreset = useRef<string | undefined>(undefined);
  const { primary } = currentWindow();
  const hostHome = useHostHome();
  const hosted = useEmbedShell((s) => s.hosted);

  useEffect(() => {
    if (restored.current || !ready) return;
    const apply = (saved: ReturnType<typeof restoreGrid>) => {
      const { grid: current, setGrid, openThread } = useLayoutStore.getState();
      if (!saved || current.preset !== "1") return;
      setGrid(saved);
      if (routeThread) {
        openThread(routeThread);
        return;
      }
      const focused = saved.panes[saved.focused];
      if (pathname === "/" && focused && !hostHome)
        void navigate({ to: "/t/$threadId", params: { threadId: focused } });
    };
    const exists = (id: ThreadId) => id in useThreadsStore.getState().byId;

    if (!primary) {
      restored.current = true;
      void window.gram?.windowLayout?.().then((layout) => {
        persisted.current = layout ? JSON.stringify(layout) : undefined;
        persistedPreset.current = layout?.preset;
        apply(layout ? restoreGrid({ grid: layout }, exists) : undefined);
      });
      return;
    }
    if (!settings) return;
    restored.current = true;
    const layout = settings.layout;
    persisted.current = layout?.grid ? JSON.stringify(layout.grid) : undefined;
    persistedPreset.current = layout?.grid?.preset;
    apply(restoreGrid(layout, exists));
  }, [settings, ready, routeThread, pathname, navigate, primary, hostHome]);

  useEffect(() => {
    if (!restored.current) return;
    const layout = gridLayout(grid);
    const key = JSON.stringify(layout);
    if (key === persisted.current) return;
    const flush = () => {
      if (key === persisted.current) return;
      persisted.current = key;
      persistedPreset.current = layout.preset;
      if (!primary) {
        window.gram?.setWindowLayout?.(layout);
        return;
      }
      api.updateSettings({ layout: { grid: layout } }).catch((error: unknown) => {
        if (!isNotImplemented(error)) console.error("settings sync: save grid", error);
      });
    };
    const plainSinglePaneSwitch =
      !hosted &&
      layout.preset === "1" &&
      persistedPreset.current === "1" &&
      layout.panes[0] !== null;
    const delay = plainSinglePaneSwitch ? SINGLE_PANE_PERSIST_DEBOUNCE_MS : PERSIST_DEBOUNCE_MS;
    const timer = setTimeout(flush, delay);
    const onHidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", flush);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", flush);
    };
  }, [api, grid, primary, hosted]);
}
