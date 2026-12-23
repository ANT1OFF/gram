import { fieldsOf } from "@gram/contracts";

import { oneOf } from "@/lib/one-of";

import type { LayoutState, RightPanelTab, ShellContext } from "./layout";
import { WORK_LIST_WIDTH } from "./work-width";

const CHAT_BESIDE_FIRST_WORK = 520;

/** Whether the panel is open, and on what: kept apart for orchestrators and for every other thread. */
export interface PanelPlace {
  readonly open: boolean;
  readonly tab: RightPanelTab;
}

/** An orchestrator's panel before it is ever moved: open, on its work, in a window with room for it. */
export const FIRST_WORK_PANEL: PanelPlace = { open: true, tab: "workers" };

const hasRoom = (place: PanelPlace, windowWidth: number): boolean =>
  place !== FIRST_WORK_PANEL || windowWidth >= WORK_LIST_WIDTH + CHAT_BESIDE_FIRST_WORK;

/** The panel beside a coding thread, which settings keep, whichever kind of thread is in view. */
export const threadPanel = (
  state: Pick<LayoutState, "panelOpen" | "panelTab" | "atOrchestrator" | "panelElsewhere">,
): PanelPlace =>
  state.atOrchestrator ? state.panelElsewhere : { open: state.panelOpen, tab: state.panelTab };

/** What changes as a thread of the other kind comes into view: each kind gets its own panel back. */
export const panelForKind = (state: LayoutState, context: ShellContext): Partial<LayoutState> => {
  const atOrchestrator = context.orchestrator === true;
  const asked = state.panelAskedFor;
  const settled = context.threadId === asked ? { panelAskedFor: undefined } : {};
  if (!context.threadInView || atOrchestrator === state.atOrchestrator) return settled;
  const left = { open: state.panelOpen, tab: state.panelTab };
  if (asked !== undefined && context.threadId === asked) {
    const panelElsewhere: PanelPlace = atOrchestrator
      ? { open: true, tab: "diff" }
      : FIRST_WORK_PANEL;
    return { ...settled, atOrchestrator, panelElsewhere };
  }
  const { open, tab } = state.panelElsewhere;
  return {
    ...settled,
    atOrchestrator,
    panelOpen: open && hasRoom(state.panelElsewhere, context.windowWidth),
    panelTab: tab,
    panelElsewhere: left,
  };
};

/** The stored panel of the kind of thread not in view; nothing when it is malformed. */
export const storedPanels = (
  raw: unknown,
  tabs: readonly RightPanelTab[],
): Partial<Pick<LayoutState, "atOrchestrator" | "panelElsewhere">> => {
  const stored = fieldsOf(raw);
  const elsewhere = fieldsOf(stored.get("panelElsewhere"));
  const tab = oneOf(tabs, elsewhere.get("tab"));
  const open = elsewhere.get("open");
  return tab === undefined || typeof open !== "boolean"
    ? {}
    : { panelElsewhere: { open, tab }, atOrchestrator: stored.get("atOrchestrator") === true };
};
