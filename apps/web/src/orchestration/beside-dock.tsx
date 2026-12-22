import type { ThreadId } from "@gram/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { useRouteThreadId } from "@/shell/route-params";
import { fitShell, useLayoutStore } from "@/stores/layout";
import { useThreadsStore } from "@/stores/threads";

import {
  backToWorkers,
  besideShown,
  checkRestored,
  closeBeside,
  openBesideFrom,
  orchestratorOf,
  useBesideStore,
} from "./beside-store";

/**
 * Keeps a worker restored from storage only while it is still a worker of the orchestrator in
 * view, and closes it once the worker is gone. Mounted with the thread page, as the panel isn't
 * while hidden.
 */
export function useBesideSync() {
  const worker = useBesideStore((s) => s.worker);
  const restored = useBesideStore((s) => s.restored);
  const record = useBesideStore((s) => s.record);
  const known = useThreadsStore((s) =>
    worker === undefined ? false : s.byId[worker] !== undefined,
  );
  const paneShown = useLayoutStore((s) => fitShell(s).panel !== "none");
  useEffect(() => {
    if (!paneShown && useBesideStore.getState().current !== undefined) {
      useBesideStore.setState({ current: undefined });
    }
  }, [paneShown]);
  const ready = useThreadsStore((s) => s.ready);
  const route = useRouteThreadId();
  useEffect(() => {
    if (ready && restored) checkRestored(route);
  }, [ready, restored, route]);
  useEffect(() => {
    if (worker !== undefined && ready && !known && !record) closeBeside();
  }, [worker, ready, known, record]);
  const lastRoute = useRef(route);
  useEffect(() => {
    if (lastRoute.current === route) return;
    lastRoute.current = route;
    const open = useBesideStore.getState().worker;
    if (route === undefined || open === undefined) return;
    const orchestrator = orchestratorOf(open);
    const inView =
      orchestrator === route ||
      (orchestrator !== undefined && useLayoutStore.getState().grid.panes.includes(orchestrator));
    if (open === route || (orchestrator !== undefined && !inView)) closeBeside();
  }, [route]);
  useWorkAddress(route, ready);
}

/**
 * Keeps the open piece of work in the address, `/t/<orchestrator>?work=<worker>`: a link or a
 * reload opens it again, and Back closes it. Whichever of the two changed is followed.
 */
function useWorkAddress(route: ThreadId | undefined, ready: boolean) {
  const { work } = useSearch({ strict: false });
  const shown = useBesideStore(besideShown);
  const navigate = useNavigate();
  const synced = useRef<{ work: ThreadId | undefined; shown: ThreadId | undefined }>({
    work: undefined,
    shown: undefined,
  });
  useEffect(() => {
    if (!ready || route === undefined) return;
    const last = synced.current;
    if (shown !== last.shown || (shown !== undefined && shown === work)) {
      const here = shown !== undefined && orchestratorOf(shown) === route ? shown : undefined;
      if (shown !== undefined && here === undefined) return;
      synced.current = { work: here, shown };
      if (here === work) return;
      void navigate({
        to: "/t/$threadId",
        params: { threadId: route },
        search: here === undefined ? {} : { work: here },
        replace: work !== undefined || here === undefined,
      });
      return;
    }
    if (work === last.work) return;
    synced.current = { work, shown };
    if (work === undefined) {
      if (besideShown(useBesideStore.getState()) !== undefined) backToWorkers();
    } else if (!openBesideFrom(route, work) && orchestratorOf(work) === route) {
      void navigate({ to: "/t/$threadId", params: { threadId: work }, replace: true });
    }
  }, [navigate, ready, route, shown, work]);
}
