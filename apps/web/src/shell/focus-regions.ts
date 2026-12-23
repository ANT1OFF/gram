import {
  drawnVirtualRow,
  scrollVirtualRow,
  virtualCurrent,
  virtualLists,
} from "@/lib/virtual-rows";
import { fitShell, useLayoutStore, type RightPanelTab } from "@/stores/layout";
import { DOCK_ITEM, navigationNow } from "@/stores/navigation";
import { OVERVIEW_ROOT } from "@/views/shell-layout";
import { painted } from "@/lib/timers";

/** What marks a row of the overview sidebar as a stop for its arrow keys. */
export const OVERVIEW_STOP = "data-overview-stop";

/** The overview's stops that can take focus now: enabled, and not inside a folded section. */
export const overviewStops = (root: ParentNode): HTMLElement[] =>
  [...root.querySelectorAll<HTMLElement>(`[${OVERVIEW_STOP}]:not(:disabled)`)].filter(
    (stop) => stop.closest("[hidden]") === null,
  );

/** Focuses what `find` returns once it has rendered, trying for a few frames. */
export async function focusWhenRendered(
  find: () => HTMLElement | null,
  frames = 10,
): Promise<boolean> {
  for (let frame = 0; frame < frames; frame++) {
    const target = find();
    if (target) {
      target.focus();
      return true;
    }
    await painted();
  }
  return false;
}

/** The overview's current row (or tile), else its first; a hidden overview shows first. */
export function focusSidebar(): Promise<boolean> {
  const nav = navigationNow();
  if (nav.position !== "side") {
    return focusWhenRendered(() => {
      const items = [...document.querySelectorAll<HTMLElement>(`[${DOCK_ITEM}]`)];
      return items.find((item) => item.getAttribute("aria-current") === "page") ?? items[0] ?? null;
    });
  }
  const layout = useLayoutStore.getState();
  if (!nav.autoHide && fitShell(layout).sidebar === "none") layout.toggleOverview();
  let tries = 0;
  return focusWhenRendered(() => {
    const overview = document.querySelector<HTMLElement>(`[${OVERVIEW_ROOT}]`);
    const stops = overview === null ? [] : overviewStops(overview);
    const current = stops.find((stop) => stop.getAttribute("aria-current") === "true");
    if (current !== undefined) return current;
    const list =
      overview === null
        ? undefined
        : virtualLists(overview).find(
            (each) => virtualCurrent(each) !== -1 && each.closest("[hidden]") === null,
          );
    tries++;
    if (list !== undefined && drawnVirtualRow(list, virtualCurrent(list)) === null && tries < 9) {
      scrollVirtualRow(list, virtualCurrent(list));
      return null;
    }
    return stops[0] ?? null;
  });
}

/** The right panel's selected tab; a hidden panel opens first. */
export function focusPanel(): Promise<boolean> {
  const layout = useLayoutStore.getState();
  if (fitShell(layout).panel === "none") layout.togglePanel();
  return focusWhenRendered(() =>
    document.querySelector<HTMLElement>(
      '[data-testid="right-panel"] [role="tab"][aria-selected="true"]',
    ),
  );
}

/** One tab of the right panel, once it is the one shown: for what opened it and is gone since. */
export const focusPanelTab = (tab: RightPanelTab): Promise<boolean> =>
  focusWhenRendered(
    () =>
      document.querySelector<HTMLElement>(
        `[data-testid="right-panel"] [data-panel-tab="${tab}"][aria-selected="true"]`,
      ),
    30,
  );
