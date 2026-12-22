import {
  fieldsOf,
  GRID_SHAPES,
  loopbackUrl,
  OVERVIEW_HIDDEN_BY_DEFAULT,
  OVERVIEW_OPTIONAL_SECTIONS,
  previewFileFragment,
  previewFileKind,
  previewFileTarget,
  webUrl,
  type GridPreset,
  type OverviewOptionalSection,
  type OverviewSidebar,
  type PanelKind,
  type PanelTab,
  type ThreadId,
  type ThreadSummary,
  type WorkspaceId,
} from "@gram/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { oneOf } from "@/lib/one-of";

export type RightPanelTab = PanelTab;

export interface WidthBounds {
  min: number;
  max: number;
  default: number;
}

export const SIDEBAR_WIDTH: WidthBounds = { min: 180, max: 520, default: 248 };
/**
 * `max` only bounds a stored width: the window decides how wide the panel shows, through
 * `panelBounds`.
 */
export const PANEL_WIDTH: WidthBounds = { min: 240, max: 4096, default: 352 };
/**
 * The Diff and PR tabs' width until the user drags one: this share of the window, so code, checks and
 * the conversation get room to read. A drag there is kept apart from the other tabs' `panelWidth`.
 */
export const REVIEW_WIDTH_SHARE = 0.55;
/**
 * The chat a review leaves when it sizes itself: the transcript's reading width
 * (`--thread-max-width`, 48rem) and its gutters, so the review takes only the room the transcript
 * leaves empty, and the title bar keeps its chips and crumbs. A drag goes past it, down to
 * `CHAT_MIN_WIDTH`.
 */
export const REVIEW_CHAT_WIDTH = 800;
/**
 * What's left of the chat beside a review in focus: a strip that keeps the conversation readable,
 * its latest message and any decision waiting on the user, with the way back.
 */
export const REVIEW_STRIP_WIDTH = 300;
/** The strip in a window too narrow for it beside a readable review: its way back and title only. */
export const REVIEW_STRIP_RAIL = 48;
const REVIEW_FOCUS_MIN = 640;
/** The Work list's width until the user drags the panel: room for a row's answers. */
export const WORK_LIST_WIDTH = 408;
/** The share of the window an open piece of work takes, once the chat has its own minimum. */
const WORK_OPEN_SHARE = 0.6;
const WORK_OPEN_MIN = 960;

/** The strip a review in focus leaves the chat in a window this wide. */
export const reviewStripWidth = (windowWidth: number): number =>
  windowWidth - REVIEW_STRIP_WIDTH >= REVIEW_FOCUS_MIN ? REVIEW_STRIP_WIDTH : REVIEW_STRIP_RAIL;
/** The narrowest the chat (or grid) gets while the panel beside it is dragged wider. */
export const CHAT_MIN_WIDTH = 360;
/**
 * The narrowest the chat gets beside a review, while the window has room for both: the transcript
 * stays readable and the composer keeps its pickers' words. Short of that room it falls back to
 * `CHAT_MIN_WIDTH`, and the review offers its focus instead.
 */
export const REVIEW_CHAT_MIN_WIDTH = 520;
/**
 * The narrowest a review reads well beside the chat. Held at its bound below this, the review is
 * cramped and offers Focus review, which gives it the window.
 */
export const REVIEW_READ_WIDTH = 480;
/** The compact overview's rail: a tile per workspace. */
export const OVERVIEW_RAIL_WIDTH = 60;
/** From this wide an automatic overview is open; narrower, it is compact. */
export const OVERVIEW_OPEN_FROM = 1280;

/**
 * The overview as a window this wide shows it: the mode picked, or for automatic (`undefined`) open
 * from `OVERVIEW_OPEN_FROM` and compact below it.
 */
export const overviewShown = (
  mode: OverviewSidebar | undefined,
  windowWidth: number,
): OverviewSidebar => mode ?? (windowWidth >= OVERVIEW_OPEN_FROM ? "open" : "compact");

const PANEL_TABS: readonly RightPanelTab[] = [
  "diff",
  "pr",
  "files",
  "terminal",
  "preview",
  "connectors",
  "reviews",
  "notifications",
  "workers",
  "jobs",
  "docs",
  "pages",
];

/** The tabs that are a review: they open wide, and can take the window in focus. */
export const isReviewTab = (tab: RightPanelTab): boolean => tab === "diff" || tab === "pr";

/**
 * The panel is sized as a review: a review tab beside a thread's chat, or a piece of work open
 * beside the orchestrator's (`workOpen`). Beside a grid of panes or an orchestrator's chat with
 * nothing open (`chatBusy`), which need the room themselves, it keeps the other tabs' width.
 */
export const reviewSized = (
  state: Pick<LayoutState, "panelTab" | "chatBusy" | "workOpen">,
): boolean => state.workOpen === true || besideOwnChat(state);

const besideOwnChat = (state: Pick<LayoutState, "panelTab" | "chatBusy">): boolean =>
  isReviewTab(state.panelTab) && state.chatBusy !== true;

const openWorkWidth = (windowWidth: number, sidebarWidth: number): number =>
  Math.min(
    windowWidth - sidebarWidth - CHAT_MIN_WIDTH,
    Math.max(WORK_OPEN_MIN, Math.round(windowWidth * WORK_OPEN_SHARE)),
  );

/**
 * The width the panel asks for on its tab beside a `sidebarWidth` overview, before the window has
 * its say: a review's own width (the remembered drag, else `REVIEW_WIDTH_SHARE` of the window as far
 * as it leaves the chat `REVIEW_CHAT_WIDTH`, never narrower than the other tabs'), or `panelWidth`.
 */
export const panelWidthFor = (
  state: Pick<
    LayoutState,
    "panelTab" | "panelWidth" | "reviewWidth" | "windowWidth" | "chatBusy" | "workOpen"
  >,
  sidebarWidth: number,
): number => {
  const { panelWidth, windowWidth } = state;
  if (state.workOpen === true)
    return state.reviewWidth ?? Math.max(panelWidth, openWorkWidth(windowWidth, sidebarWidth));
  if (state.panelTab === "workers")
    return panelWidth === PANEL_WIDTH.default ? WORK_LIST_WIDTH : panelWidth;
  return besideOwnChat(state)
    ? (state.reviewWidth ??
        Math.max(
          state.panelWidth,
          Math.min(
            Math.round(state.windowWidth * REVIEW_WIDTH_SHARE),
            state.windowWidth - sidebarWidth - REVIEW_CHAT_WIDTH,
          ),
        ))
    : state.panelWidth;
};

export const clampWidth = (width: number, bounds: WidthBounds): number =>
  Number.isFinite(width)
    ? Math.round(Math.min(bounds.max, Math.max(bounds.min, width)))
    : bounds.default;

/**
 * The panel's bounds in a window this wide, beside an overview `sidebar` wide, leaving the chat
 * `chatMin`.
 */
export const panelBounds = (
  windowWidth: number,
  sidebar: number,
  chatMin: number = CHAT_MIN_WIDTH,
): WidthBounds => ({
  ...PANEL_WIDTH,
  max: Math.max(PANEL_WIDTH.min, Math.floor(windowWidth - sidebar - chatMin)),
});

/**
 * The narrowest the chat gets beside the panel on its tab: `REVIEW_CHAT_MIN_WIDTH` beside a review
 * while the window holds it and the panel's minimum, else `CHAT_MIN_WIDTH`.
 */
export const chatMinWidth = (
  state: Pick<LayoutState, "panelTab" | "chatBusy" | "windowWidth" | "workOpen">,
  sidebar: number,
): number =>
  state.workOpen !== true &&
  besideOwnChat(state) &&
  state.windowWidth - sidebar - REVIEW_CHAT_MIN_WIDTH >= PANEL_WIDTH.min
    ? REVIEW_CHAT_MIN_WIDTH
    : CHAT_MIN_WIDTH;

/** `panelBounds` for the panel's tab: a review leaves the chat more room than the other tabs. */
export const panelBoundsFor = (
  state: Pick<LayoutState, "panelTab" | "chatBusy" | "windowWidth" | "workOpen">,
  sidebar: number,
): WidthBounds => panelBounds(state.windowWidth, sidebar, chatMinWidth(state, sidebar));

interface ShellContext {
  windowWidth: number;
  threadInView: boolean;
  threadQuiet?: boolean | undefined;
  panelBarred?: boolean | undefined;
  page: string;
  chatBusy?: boolean | undefined;
  /** The thread in view. */
  threadId?: ThreadId | undefined;
  /** The thread in view is an orchestrator, which keeps a panel of its own: `panelElsewhere`. */
  orchestrator?: boolean | undefined;
  lightsInset?: number | undefined;
}

const SIDEBAR_TOGGLE_ROOM = 32;

/**
 * Where the chat's room starts for the panel's bounds: past the sidebar, or with none shown, past
 * macOS's window buttons and the Show sidebar the title bar then carries after them. The panel
 * leaves the chat `CHAT_MIN_WIDTH` past that, so a dragged panel never leaves the title bar less
 * room than its folded controls and a few letters of the title need.
 */
export const chatBarStart = (sidebarWidth: number, lightsInset: number | undefined): number =>
  sidebarWidth > 0 ? sidebarWidth : lightsInset ? lightsInset + SIDEBAR_TOGGLE_ROOM : 0;

/** The page `pathname` is, for `ShellContext.page`: Settings is one page across its tabs. */
export const shellPage = (pathname: string): string =>
  pathname === "/settings" || pathname.startsWith("/settings/") ? "/settings" : pathname;

/** The inputs `fitShell` reads. */
export type ShellFitInput = Omit<ShellContext, "page" | "orchestrator" | "threadId"> &
  Pick<
    LayoutState,
    | "focusMode"
    | "sidebarWidth"
    | "sidebarPeek"
    | "overviewSidebar"
    | "panelOpen"
    | "panelWidth"
    | "panelExpanded"
    | "panelPeek"
    | "panelTab"
    | "reviewWidth"
    | "reviewFocus"
    | "workOpen"
    | "reviewRequestsPlacement"
    | "openPrsPlacement"
  >;

/** How the shell lays the side panels out in the room it has. */
export interface ShellFit {
  /** `compact` is the overview's rail, `OVERVIEW_RAIL_WIDTH` wide. */
  sidebar: "full" | "compact" | "none";
  /** The sidebar's column; the stored width when there is room for it. */
  sidebarWidth: number;
  /** `side` beside the chat, `over` it (expanded), or not shown. */
  panel: "side" | "over" | "none";
  panelWidth: number;
  /** A side panel fits beside the chat at its narrowest. */
  panelRoom: boolean;
  /** The expanded sidebar fits beside the chat at its narrowest. */
  sidebarRoom: boolean;
  /**
   * A review in focus: the panel takes the window but for a `reviewStripWidth` strip of the chat,
   * the overview hidden.
   */
  reviewFocus: boolean;
  /**
   * A review beside the chat held at its bound below `REVIEW_READ_WIDTH`: the window has no room to
   * read it and the conversation side by side, so the panel offers Focus review.
   */
  reviewCramped: boolean;
  /**
   * A review beside the chat narrower than `REVIEW_READ_WIDTH`, held at its bound or not: the
   * action beside its tabs offers Focus review in words.
   */
  reviewNarrow: boolean;
}

/**
 * The side panels for a window this wide, keeping `CHAT_MIN_WIDTH` for the chat, grid, board or
 * Settings between them. Short of room, the panel narrows to its minimum, then the sidebar to its,
 * then the panel steps aside (it can still open over the chat) and last the sidebar steps aside.
 * Stored widths and flags are never changed, so a wider window gets them back.
 */
export function fitShell(input: ShellFitInput): ShellFit {
  const room = input.windowWidth - CHAT_MIN_WIDTH;
  const reviewsTab = input.panelTab === "reviews" && reviewsTabShown(input);
  const open =
    input.panelBarred !== true &&
    (input.threadInView
      ? input.panelPeek || (input.panelOpen && !quietDiff(input))
      : input.panelPeek || (reviewsTab && input.panelOpen));
  const sidebarRoom = SIDEBAR_WIDTH.min <= room;

  const shown = overviewShown(input.overviewSidebar, input.windowWidth);
  let sidebar: ShellFit["sidebar"] =
    input.focusMode || shown === "hidden" ? "none" : shown === "compact" ? "compact" : "full";
  const keptOpen = input.sidebarPeek || input.overviewSidebar === "open";
  const keptCompact = input.overviewSidebar === "compact";
  const kept = keptOpen || keptCompact;
  const sidebarMin = kept ? Math.max(0, Math.min(SIDEBAR_WIDTH.min, room)) : SIDEBAR_WIDTH.min;
  const shrunkSidebar = (space: number) =>
    Math.max(sidebarMin, Math.min(input.sidebarWidth, space));
  const railWidth = kept ? Math.max(0, Math.min(OVERVIEW_RAIL_WIDTH, room)) : OVERVIEW_RAIL_WIDTH;
  const fits = keptOpen || (keptCompact ? OVERVIEW_RAIL_WIDTH <= room : sidebarRoom);
  if (sidebar !== "none" && !fits) sidebar = "none";
  const panelRoom =
    (sidebar === "full" ? SIDEBAR_WIDTH.min : sidebar === "compact" ? OVERVIEW_RAIL_WIDTH : 0) +
      PANEL_WIDTH.min <=
    room;
  const panel: ShellFit["panel"] =
    input.focusMode || !open ? "none" : input.panelExpanded ? "over" : panelRoom ? "side" : "none";

  const sidebarWidth =
    sidebar === "none"
      ? 0
      : sidebar === "compact"
        ? railWidth
        : shrunkSidebar(panel === "side" ? room - PANEL_WIDTH.min : room);
  const beside = Math.max(0, input.windowWidth - sidebarWidth);
  const chatStart = chatBarStart(sidebarWidth, input.lightsInset);
  if (
    input.reviewFocus &&
    panel !== "none" &&
    isReviewTab(input.panelTab) &&
    input.windowWidth - reviewStripWidth(input.windowWidth) >= PANEL_WIDTH.min
  ) {
    return {
      sidebar: "none",
      sidebarWidth: 0,
      panel: "side",
      panelWidth: input.windowWidth - reviewStripWidth(input.windowWidth),
      panelRoom,
      sidebarRoom,
      reviewFocus: true,
      reviewCramped: false,
      reviewNarrow: false,
    };
  }
  const bounds = panelBoundsFor(input, chatStart);
  const panelWidth =
    panel === "side"
      ? clampWidth(panelWidthFor(input, sidebarWidth), bounds)
      : panel === "over"
        ? beside
        : 0;
  const reviewNarrow = panel === "side" && besideOwnChat(input) && panelWidth < REVIEW_READ_WIDTH;
  const reviewCramped = reviewNarrow && panelWidth >= bounds.max;
  return {
    sidebar,
    sidebarWidth,
    panel,
    panelWidth,
    panelRoom,
    sidebarRoom,
    reviewFocus: false,
    reviewCramped,
    reviewNarrow,
  };
}

const quietDiff = (state: Pick<ShellFitInput, "threadInView" | "threadQuiet" | "panelTab">) =>
  state.threadInView && state.threadQuiet === true && state.panelTab === "diff";

const showPanelPatch = (state: ShellFitInput): Partial<LayoutState> => {
  const { panelRoom } = fitShell(state);
  return state.threadInView && !quietDiff(state)
    ? { focusMode: false, panelOpen: true, panelExpanded: !panelRoom }
    : { focusMode: false, panelPeek: true, panelExpanded: !panelRoom };
};

const reviewFocusFor = (
  state: Pick<LayoutState, "reviewFocus">,
  tab: RightPanelTab,
): Partial<LayoutState> => (state.reviewFocus && !isReviewTab(tab) ? { reviewFocus: false } : {});

export type FocusDirection = "left" | "right" | "up" | "down";

/** What a scoped palette lists the commands of: a context menu's More… opens one. */
export type PaletteScope =
  | { readonly kind: "thread"; readonly threadId: ThreadId }
  | { readonly kind: "workspace"; readonly workspaceId: WorkspaceId };

export const GRID_PRESETS: readonly GridPreset[] = ["1", "2c", "3c", "2x2", "2x3", "3c2r"];

export const PRESET_LABELS: Record<GridPreset, string> = {
  "1": "1 pane",
  "2c": "2 columns",
  "3c": "3 columns",
  "2x2": "2×2",
  "2x3": "2 columns × 3 rows",
  "3c2r": "3 columns × 2 rows",
};

/** The smallest share of two neighbouring panes a divider leaves either of them. */
export const MIN_PANE_SHARE = 0.15;

export interface GridState {
  preset: GridPreset;
  /** One entry per pane, row by row; `null` is an empty pane. */
  panes: readonly (ThreadId | null)[];
  /** Relative column widths; even while absent. */
  colFr: readonly number[] | undefined;
  /** Relative row heights; even while absent. */
  rowFr: readonly number[] | undefined;
  /** Index of the pane that owns the keyboard; its thread is the route's thread. */
  focused: number;
  /** Shows only the focused pane. Local, not persisted. */
  maximized: boolean;
}

export const EMPTY_GRID: GridState = {
  preset: "1",
  panes: [null],
  colFr: undefined,
  rowFr: undefined,
  focused: 0,
  maximized: false,
};

export const paneCount = (preset: GridPreset): number =>
  GRID_SHAPES[preset].cols * GRID_SHAPES[preset].rows;

/** Growing adds empty panes; shrinking compacts the threads and keeps the focused one. */
export function withPreset(grid: GridState, preset: GridPreset): GridState {
  const count = paneCount(preset);
  const focusedThread = grid.panes[grid.focused] ?? null;
  let panes: (ThreadId | null)[];
  if (count >= grid.panes.length) {
    panes = [...grid.panes, ...Array.from({ length: count - grid.panes.length }, () => null)];
  } else {
    let threads = grid.panes.filter((id): id is ThreadId => id !== null);
    if (focusedThread && threads.indexOf(focusedThread) >= count) {
      threads = [focusedThread, ...threads.filter((id) => id !== focusedThread)];
    }
    panes = Array.from({ length: count }, (_, i): ThreadId | null => threads[i] ?? null);
  }
  const focused = focusedThread
    ? Math.max(0, panes.indexOf(focusedThread))
    : Math.min(grid.focused, count - 1);
  return { preset, panes, colFr: undefined, rowFr: undefined, focused, maximized: false };
}

function focusAt(grid: GridState, index: number): GridState {
  if (index < 0 || index >= grid.panes.length || index === grid.focused) return grid;
  return { ...grid, focused: index };
}

/** Puts `threadId` in pane `index` and focuses it; a thread already shown is focused where it is. */
export function assignPane(grid: GridState, index: number, threadId: ThreadId): GridState {
  if (index < 0 || index >= grid.panes.length) return grid;
  const existing = grid.panes.indexOf(threadId);
  if (existing !== -1) return focusAt(grid, existing);
  const panes = [...grid.panes];
  panes[index] = threadId;
  return { ...grid, panes, focused: index };
}

export const openThreadIn = (grid: GridState, threadId: ThreadId): GridState =>
  assignPane(grid, grid.focused, threadId);

const cellOf = (grid: GridState, index: number) => {
  const { cols } = GRID_SHAPES[grid.preset];
  return { row: Math.floor(index / cols), col: index % cols };
};

const occupiedPanes = (panes: readonly (ThreadId | null)[]): number[] =>
  panes.flatMap((id, i) => (id === null ? [] : [i]));

/**
 * Empties pane `index`. Closing the focused pane moves focus to the nearest pane with a thread: the
 * fewest steps across the grid, then the next pane in reading order, wrapping around.
 */
export function closePaneAt(grid: GridState, index: number): GridState {
  if (index < 0 || index >= grid.panes.length) return grid;
  const panes = [...grid.panes];
  panes[index] = null;
  if (index !== grid.focused) return { ...grid, panes };
  const at = cellOf(grid, index);
  const steps = (i: number) => {
    const cell = cellOf(grid, i);
    return Math.abs(cell.row - at.row) + Math.abs(cell.col - at.col);
  };
  const after = (i: number) => (i - index + panes.length) % panes.length;
  const nearest = occupiedPanes(panes).toSorted(
    (a, b) => steps(a) - steps(b) || after(a) - after(b),
  )[0];
  return { ...grid, panes, focused: nearest ?? index, maximized: false };
}

/**
 * Focuses the next (`1`) or previous (`-1`) pane in reading order, wrapping around. Panes with a
 * thread are the stops; with fewer than two of them, every pane is.
 */
export function cycleFocusIn(grid: GridState, delta: 1 | -1): GridState {
  if (grid.panes.length < 2) return grid;
  const occupied = occupiedPanes(grid.panes);
  const stops = occupied.length >= 2 ? occupied : grid.panes.map((_, i) => i);
  const onward = stops.filter((i) => (delta === 1 ? i > grid.focused : i < grid.focused));
  const next = delta === 1 ? (onward[0] ?? stops[0]) : (onward.at(-1) ?? stops.at(-1));
  return next === undefined ? grid : focusAt(grid, next);
}

/** Swaps the threads in panes `from` and `to`; focus follows the moved thread to `to`. */
export function swapPanes(grid: GridState, from: number, to: number): GridState {
  const count = grid.panes.length;
  if (from === to || from < 0 || to < 0 || from >= count || to >= count) return grid;
  const panes = [...grid.panes];
  panes[from] = grid.panes[to] ?? null;
  panes[to] = grid.panes[from] ?? null;
  return { ...grid, panes, focused: to };
}

export function moveFocusIn(grid: GridState, direction: FocusDirection): GridState {
  const { cols } = GRID_SHAPES[grid.preset];
  const rows = Math.ceil(grid.panes.length / cols);
  let row = Math.floor(grid.focused / cols);
  let col = grid.focused % cols;
  if (direction === "left") col = Math.max(0, col - 1);
  else if (direction === "right") col = Math.min(cols - 1, col + 1);
  else if (direction === "up") row = Math.max(0, row - 1);
  else row = Math.min(rows - 1, row + 1);
  return focusAt(grid, row * cols + col);
}

/** `⌘\`: a single pane splits into two columns beside `candidate`; a grid collapses to its focused pane. */
export function toggleSplitIn(grid: GridState, candidate: ThreadId | undefined): GridState {
  if (grid.preset !== "1") return withPreset(grid, "1");
  const split = withPreset(grid, "2c");
  if (!candidate || split.panes.includes(candidate)) return split;
  return { ...split, panes: [split.panes[0] ?? null, candidate] };
}

/** Moves the boundary after pane `index` so it takes `share` of the pair; the pair's total is kept. */
export function resizeFractions(fr: readonly number[], index: number, share: number): number[] {
  const next = [...fr];
  const a = fr[index];
  const b = fr[index + 1];
  if (a === undefined || b === undefined || !Number.isFinite(share)) return next;
  const pair = a + b;
  const first = pair * Math.min(1 - MIN_PANE_SHARE, Math.max(MIN_PANE_SHARE, share));
  next[index] = first;
  next[index + 1] = pair - first;
  return next;
}

/** The most recently active thread that isn't parked or already shown. */
export function splitCandidate(
  summaries: Iterable<ThreadSummary>,
  shown: readonly (ThreadId | null)[],
): ThreadId | undefined {
  return [...summaries]
    .filter((s) => !s.thread.parked && !shown.includes(s.thread.id))
    .toSorted((a, b) => b.thread.lastActivityAt - a.thread.lastActivityAt)[0]?.thread.id;
}

export interface SidePanels {
  /** The overview's width; synced with `Settings.sidebar.width`. */
  sidebarWidth: number;
  /** The right panel is shown; synced with `Settings.panel`, like its width and tab. */
  panelOpen: boolean;
  panelWidth: number;
  panelTab: RightPanelTab;
  /** Hides both side panels, leaving the chat or grid; synced with `Settings.layout.focusMode`. */
  focusMode: boolean;
  /**
   * The Orchestrator layout's overview sidebar as picked, `undefined` for automatic; synced with
   * `Settings.layout.overviewSidebar` (`overviewSidebarOf`).
   */
  overviewSidebar: OverviewSidebar | undefined;
}

const OVERVIEW_SIDEBAR_MODES: readonly OverviewSidebar[] = ["open", "compact", "hidden"];

/** Whether the panel is open, and on what: kept apart for orchestrators and for every other thread. */
export interface PanelPlace {
  readonly open: boolean;
  readonly tab: RightPanelTab;
}

const FIRST_WORK_PANEL: PanelPlace = { open: true, tab: "workers" };

/** The panel beside a coding thread, which settings keep, whichever kind of thread is in view. */
export const threadPanel = (
  state: Pick<LayoutState, "panelOpen" | "panelTab" | "atOrchestrator" | "panelElsewhere">,
): PanelPlace =>
  state.atOrchestrator ? state.panelElsewhere : { open: state.panelOpen, tab: state.panelTab };

const panelForKind = (state: LayoutState, context: ShellContext): Partial<LayoutState> => {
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
  return { ...settled, atOrchestrator, panelOpen: open, panelTab: tab, panelElsewhere: left };
};

/** Stored side-panel state; malformed values are dropped so the defaults apply. */
export function sanitizeSidePanels(
  raw: unknown,
): Partial<SidePanels & Pick<LayoutState, "atOrchestrator" | "panelElsewhere">> {
  const r = fieldsOf(raw);
  const flag = (key: "panelOpen" | "focusMode") => {
    const value = r.get(key);
    return typeof value === "boolean" ? { [key]: value } : {};
  };
  const sidebarWidth = r.get("sidebarWidth");
  const panelWidth = r.get("panelWidth");
  const panelTab = oneOf(PANEL_TABS, r.get("panelTab"));
  const overviewSidebar = oneOf(OVERVIEW_SIDEBAR_MODES, r.get("overviewSidebar"));
  const elsewhere = fieldsOf(r.get("panelElsewhere"));
  const otherTab = oneOf(PANEL_TABS, elsewhere.get("tab"));
  const otherOpen = elsewhere.get("open");
  return {
    ...(otherTab === undefined || typeof otherOpen !== "boolean"
      ? {}
      : {
          panelElsewhere: { open: otherOpen, tab: otherTab },
          atOrchestrator: r.get("atOrchestrator") === true,
        }),
    ...(typeof sidebarWidth === "number"
      ? { sidebarWidth: clampWidth(sidebarWidth, SIDEBAR_WIDTH) }
      : {}),
    ...flag("panelOpen"),
    ...(typeof panelWidth === "number" ? { panelWidth: clampWidth(panelWidth, PANEL_WIDTH) } : {}),
    ...(panelTab === undefined ? {} : { panelTab }),
    ...flag("focusMode"),
    ...(overviewSidebar === undefined ? {} : { overviewSidebar }),
  };
}

/** The overview sidebar's sections, each folded by clicking its title. */
export type OverviewSection = "orchestrators" | "solo" | "rest";

/**
 * The sections that start folded: the things you check now and then. "At rest" (the pull
 * requests and Done) folds to its one title line: nothing in it needs you, the
 * Board shows what finished today and History keeps it all.
 */
export const OVERVIEW_FOLDED_BY_DEFAULT: readonly OverviewSection[] = ["rest"];

/** The overview sidebar as it was left: which sections are folded, and which show at all. */
export interface OverviewView {
  /** The sections open by default that were folded. */
  overviewFolded: readonly OverviewSection[];
  /** The sections folded by default (`OVERVIEW_FOLDED_BY_DEFAULT`) that were opened. */
  overviewUnfolded: readonly OverviewSection[];
  /** What the overview was before ⌘B hid it, which showing it again restores. */
  overviewBeforeHide: OverviewSidebar | undefined;
  /**
   * The optional sections turned off in Settings → General; synced with
   * `Settings.layout.overviewSections` (`overviewHiddenOf`).
   */
  overviewHidden: readonly OverviewOptionalSection[];
  /** How History groups its rows. */
  doneGrouping: DoneGrouping;
}

/** How History groups its rows: by when they finished, or by the orchestrator they belong to. */
export type DoneGrouping = "date" | "orchestrator";

const DONE_GROUPINGS: readonly DoneGrouping[] = ["date", "orchestrator"];

const OVERVIEW_SECTIONS: readonly OverviewSection[] = ["orchestrators", "solo", "rest"];

type OverviewFolds = Pick<OverviewView, "overviewFolded" | "overviewUnfolded">;

/** Whether `section` is folded now: by default for the ones that start folded, else once folded. */
export const overviewSectionFolded = (view: OverviewFolds, section: OverviewSection): boolean =>
  OVERVIEW_FOLDED_BY_DEFAULT.includes(section)
    ? !view.overviewUnfolded.includes(section)
    : view.overviewFolded.includes(section);

const overviewFoldPatch = (
  view: OverviewFolds,
  section: OverviewSection,
  fold: boolean,
): OverviewFolds => {
  const without = (list: readonly OverviewSection[]) => list.filter((each) => each !== section);
  if (OVERVIEW_FOLDED_BY_DEFAULT.includes(section)) {
    const rest = without(view.overviewUnfolded);
    return {
      overviewFolded: view.overviewFolded,
      overviewUnfolded: fold ? rest : [...rest, section],
    };
  }
  const rest = without(view.overviewFolded);
  return {
    overviewFolded: fold ? [...rest, section] : rest,
    overviewUnfolded: view.overviewUnfolded,
  };
};

const LEGACY_REST_SECTIONS: readonly string[] = ["pullRequests", "doneToday"];

/**
 * Stored overview view state; unknown sections are dropped. A Pull requests or Done section left
 * open before At rest took them in leaves At rest open.
 */
export function sanitizeOverviewView(raw: unknown): Partial<OverviewView> {
  const r = fieldsOf(raw);
  const folded = r.get("overviewFolded");
  const stored = r.get("overviewUnfolded");
  const unfolded = Array.isArray(stored)
    ? stored.filter((section): section is string => typeof section === "string")
    : undefined;
  if (unfolded?.some((section) => LEGACY_REST_SECTIONS.includes(section))) unfolded.push("rest");
  const hidden = r.get("overviewHidden");
  const before = oneOf(OVERVIEW_SIDEBAR_MODES, r.get("overviewBeforeHide"));
  const grouping = oneOf(DONE_GROUPINGS, r.get("doneGrouping"));
  return {
    ...(grouping === undefined ? {} : { doneGrouping: grouping }),
    ...(Array.isArray(folded)
      ? {
          overviewFolded: OVERVIEW_SECTIONS.filter(
            (section) => folded.includes(section) && !OVERVIEW_FOLDED_BY_DEFAULT.includes(section),
          ),
        }
      : {}),
    ...(Array.isArray(unfolded)
      ? {
          overviewUnfolded: OVERVIEW_FOLDED_BY_DEFAULT.filter((section) =>
            unfolded.includes(section),
          ),
        }
      : {}),
    ...(Array.isArray(hidden)
      ? { overviewHidden: OVERVIEW_OPTIONAL_SECTIONS.filter((section) => hidden.includes(section)) }
      : {}),
    ...(before === undefined || before === "hidden" ? {} : { overviewBeforeHide: before }),
  };
}

/** Where the "Review requests" list shows: the sidebar, the right panel's Reviews tab, or nowhere. */
export type ReviewRequestsPlacement = "sidebar" | "panel" | "hidden";

const REVIEW_REQUESTS_PLACEMENTS: readonly ReviewRequestsPlacement[] = [
  "sidebar",
  "panel",
  "hidden",
];

/** The right panel has its Reviews tab: one of the PR lists is placed there. */
export const reviewsTabShown = (
  s: Pick<ReviewRequestsView, "reviewRequestsPlacement" | "openPrsPlacement">,
): boolean => s.reviewRequestsPlacement === "panel" || s.openPrsPlacement === "panel";

/** The "Review requests" and "Open PRs" sections' stored view state, one set of fields each. */
export interface ReviewRequestsView {
  reviewRequestsPlacement: ReviewRequestsPlacement;
  /** The section is collapsed. */
  reviewRequestsCollapsed: boolean;
  /** Rows sit under a heading per repository instead of in one list. */
  reviewRequestsGrouped: boolean;
  /** Repositories (`owner/name`) whose group is collapsed. */
  reviewRequestsCollapsedRepos: readonly string[];
  openPrsPlacement: ReviewRequestsPlacement;
  openPrsCollapsed: boolean;
  openPrsGrouped: boolean;
  openPrsCollapsedRepos: readonly string[];
}

/** Stored PR-list view state; a field of the wrong type leaves its default in place. */
export function sanitizeReviewRequestsView(raw: unknown): Partial<ReviewRequestsView> {
  const r = fieldsOf(raw);
  const out: Partial<ReviewRequestsView> = {};
  for (const prefix of ["reviewRequests", "openPrs"] as const) {
    const placement = oneOf(REVIEW_REQUESTS_PLACEMENTS, r.get(`${prefix}Placement`));
    const collapsed = r.get(`${prefix}Collapsed`);
    const grouped = r.get(`${prefix}Grouped`);
    const repos = r.get(`${prefix}CollapsedRepos`);
    if (placement !== undefined) out[`${prefix}Placement` as const] = placement;
    if (typeof collapsed === "boolean") out[`${prefix}Collapsed` as const] = collapsed;
    if (typeof grouped === "boolean") out[`${prefix}Grouped` as const] = grouped;
    if (Array.isArray(repos))
      out[`${prefix}CollapsedRepos` as const] = repos.filter((repo) => typeof repo === "string");
  }
  return out;
}

/** How the Diff panel shows a patch: one column, or old and new side by side. */
export type DiffLayout = "unified" | "split";

/**
 * The Diff panel's stored view: its layout, whether the file tree shows, whether long lines wrap and
 * whitespace-only changes are left out; and the review tabs' own width, this machine's alone.
 */
export interface DiffView {
  diffLayout: DiffLayout;
  diffTreeShown: boolean;
  diffWrap: boolean;
  diffIgnoreWhitespace: boolean;
  /** The Diff and PR tabs' width as last dragged there; `undefined` follows the window. */
  reviewWidth: number | undefined;
}

export function sanitizeDiffView(raw: unknown): Partial<DiffView> {
  const r = fieldsOf(raw);
  const layout = r.get("diffLayout");
  const reviewWidth = r.get("reviewWidth");
  const flag = (key: "diffTreeShown" | "diffWrap" | "diffIgnoreWhitespace") => {
    const value = r.get(key);
    return typeof value === "boolean" ? { [key]: value } : {};
  };
  return {
    ...(layout === "unified" || layout === "split" ? { diffLayout: layout } : {}),
    ...flag("diffTreeShown"),
    ...flag("diffWrap"),
    ...flag("diffIgnoreWhitespace"),
    ...(typeof reviewWidth === "number"
      ? { reviewWidth: clampWidth(reviewWidth, PANEL_WIDTH) }
      : {}),
  };
}

interface PanelRequest {
  threadId: ThreadId;
  panel: PanelKind;
  target?: string;
  driven?: boolean;
}

type TargetedTab = "diff" | "files" | "pr";

type PrPanelTab = "overview" | "review";

/** A request's `target` waiting for its panel to act on it; `id` tells repeated requests apart. */
export interface PanelTarget {
  id: number;
  threadId: ThreadId;
  target: string;
}

interface PreviewSuggestion {
  id: number;
  threadId: ThreadId;
  url: string;
}

interface PreviewPage {
  id: number;
  url: string;
  driven?: boolean;
  typed?: boolean;
  webView?: string | undefined;
  file?: string | undefined;
  at?: string | undefined;
}

let requestSeq = 0;

let panelRequestsElsewhere: ((threadId: ThreadId, panel: PanelKind) => boolean) | undefined;

/** Sets where `requestPanel` sends a request for a thread shown in a pane of its own. */
export function routePanelRequests(route: typeof panelRequestsElsewhere): void {
  panelRequestsElsewhere = route;
}

export interface LayoutState
  extends SidePanels, ReviewRequestsView, OverviewView, DiffView, ShellContext {
  /** The right panel fills the space beside the sidebar, over the chat. Local, not persisted. */
  panelExpanded: boolean;
  /** The panel was opened on a page without a thread; until the route next changes. Local. */
  panelPeek: boolean;
  /** A piece of work is open beside the orchestrator's chat, which gives it the room. Local. */
  workOpen: boolean;
  /** The panel's state is the orchestrators'; `panelElsewhere` holds the other threads'. */
  atOrchestrator: boolean;
  /** The panel of the kind of thread not in view, put back when one of them is. */
  panelElsewhere: PanelPlace;
  /** The thread a panel was asked for before it came into view, so it opens on that. Local. */
  panelAskedFor: ThreadId | undefined;
  /** The Diff or PR tab takes the window but for a strip of the chat; see `fitShell`. Local. */
  reviewFocus: boolean;
  /** The overview was shown in a window too narrow for it beside the chat. Local. */
  sidebarPeek: boolean;
  grid: GridState;
  paletteOpen: boolean;
  /** Prefill for the palette input, e.g. `>` for actions. */
  paletteQuery: string;
  /** The thread or workspace the palette opened scoped to; local, not persisted. */
  paletteScope: PaletteScope | undefined;
  overlayOpen: boolean;
  /** The last request's target per tab, until that tab's panel consumes it. */
  panelTargets: Readonly<Partial<Record<TargetedTab, PanelTarget>>>;
  /** Shown as a notice in the right panel where there is no Preview tab; opened only on a click. */
  previewSuggestion: PreviewSuggestion | undefined;
  /** Each thread's Preview tab page, by thread id. Local, not persisted. */
  previewPages: Readonly<Record<string, PreviewPage>>;
  /** Held here, not in the panel, so a link can ask for the review before the panel has mounted. */
  prPanelTab: PrPanelTab;

  /** Moving the list to the right panel also opens the panel on its Reviews tab. */
  setReviewRequestsPlacement(placement: ReviewRequestsPlacement): void;
  toggleReviewRequestsCollapsed(): void;
  setReviewRequestsGrouped(grouped: boolean): void;
  toggleReviewRepoCollapsed(repo: string): void;
  /** Moving the list to the right panel also opens the panel on its Reviews tab. */
  setOpenPrsPlacement(placement: ReviewRequestsPlacement): void;
  toggleOpenPrsCollapsed(): void;
  setOpenPrsGrouped(grouped: boolean): void;
  toggleOpenPrsRepoCollapsed(repo: string): void;
  setDiffLayout(layout: DiffLayout): void;
  toggleDiffTree(): void;
  toggleDiffWrap(): void;
  toggleDiffIgnoreWhitespace(): void;
  /** The review tabs' width, kept apart from `panelWidth`; a drag there also leaves focus. */
  setReviewWidth(width: number): void;
  /**
   * Puts a review in focus, showing the Diff tab if the panel was on no review, or leaves focus.
   * In focus mode or with the panel hidden, it shows the panel first.
   */
  toggleReviewFocus(): void;
  setReviewFocus(reviewFocus: boolean): void;
  openPalette(query?: string, scope?: PaletteScope): void;
  closePalette(): void;
  setOverlayOpen(open: boolean): void;
  setPreset(preset: GridPreset): void;
  /** Focuses the pane showing `threadId`, else loads it into the focused pane. */
  openThread(threadId: ThreadId): void;
  openInPane(threadId: ThreadId, index: number): void;
  closePane(index: number): void;
  focusPane(index: number): void;
  moveFocus(direction: FocusDirection): void;
  /** ⌘⇧] / ⌘⇧[: the next or previous pane with a thread, wrapping around. */
  cycleFocus(delta: 1 | -1): void;
  swapPanes(from: number, to: number): void;
  toggleMaximize(): void;
  toggleSplit(candidate: ThreadId | undefined): void;
  /** Ignored unless there's one positive fraction per column (or row). */
  setFractions(axis: "col" | "row", fr: readonly number[]): void;
  resetFractions(): void;
  /** Replaces the grid, e.g. when restoring the saved layout. */
  setGrid(grid: GridState): void;
  setSidebarWidth(width: number): void;
  setPanelWidth(width: number): void;
  setPanelTab(tab: RightPanelTab): void;
  setPrPanelTab(tab: PrPanelTab): void;
  setPanel(panel: { open: boolean; width: number; tab: RightPanelTab }): void;
  /** Hiding the panel, or either toggle below, restores it to its width first. */
  setPanelExpanded(expanded: boolean): void;
  setFocusMode(focusMode: boolean): void;
  /** The window and route the shell is laying out; clears `panelPeek` when the page changes. */
  setShellContext(context: ShellContext): void;
  /**
   * Shows the panel on `tab` however it fits, as an explicit request to see it does; `thread` says
   * the thread it is for is about to be in view.
   */
  revealPanel(tab?: RightPanelTab, options?: { thread?: boolean }): void;
  /**
   * Picks the overview sidebar's mode; `undefined` is automatic. Picking hidden, here or through
   * the settings, records what it was as `overviewBeforeHide`, which ⌘B shows again; any other pick
   * clears that.
   */
  setOverviewSidebar(mode: OverviewSidebar | undefined): void;
  /**
   * Hides or shows the overview sidebar: shown again, it is what it was before; in focus mode, it
   * leaves focus mode with it shown.
   */
  toggleOverview(): void;
  /** Folds or unfolds one of the overview's sections. */
  toggleOverviewSection(section: OverviewSection): void;
  /** Opens one of the overview's sections if it is folded. */
  unfoldOverviewSection(section: OverviewSection): void;
  /** How Done groups its rows, in the overview and ⌘J. */
  setDoneGrouping(grouping: DoneGrouping): void;
  /** Which optional sections the overview leaves out (Settings → General). */
  setOverviewHidden(hidden: readonly OverviewOptionalSection[]): void;
  /**
   * Hides or shows the right panel as `fitShell` lays it out; in focus mode, leaves it with the
   * panel shown. Shown where it has no room, it opens over the chat; shown or hidden on a page
   * without a thread, it leaves the thread pages' panel as it was.
   */
  togglePanel(): void;
  toggleFocusMode(): void;
  /**
   * Shows the requested panel, opening the right panel if it's hidden. Ignored unless the request is
   * for `viewedThreadId`; a `preview` request is ignored unless its target is a loopback URL, and
   * opens the Preview tab where `previewPane` says there is one, or suggests the page otherwise.
   * `serverPage` says the tab shows the page an agent drives in the server's own browser, so the
   * agent browsing brings it up there too.
   */
  requestPanel(
    request: PanelRequest,
    viewedThreadId: ThreadId | undefined,
    options?: { previewPane?: boolean; serverPage?: boolean },
  ): void;
  /**
   * Loads `url` in `threadId`'s Preview tab and shows the tab; ignored unless `url` is a loopback
   * URL. `thread` says the thread is about to be in view, as for `revealPanel`.
   */
  openPreview(threadId: ThreadId, url: string, options?: { thread?: boolean }): void;
  /**
   * Loads what the user typed in the address strip in `threadId`'s Preview tab: a web page off
   * loopback (`webUrl`), in the session with the user's sign-ins, or a loopback page, which the
   * shell is told was typed (the one page its WebRTC switch is offered on).
   */
  openWebPreview(threadId: ThreadId, url: string): void;
  /**
   * Shows `path`, a Markdown or HTML file, in `threadId`'s Preview tab where `previewPane` says
   * there is one, and in the Files panel's preview otherwise. An HTML page may be named with a
   * `#fragment` (a mock's board), and `theme` asks a mock page for one of its themes.
   */
  previewFile(
    threadId: ThreadId,
    path: string,
    options: { previewPane: boolean; thread?: boolean; theme?: "dark" | "light" | undefined },
  ): void;
  /** Where `threadId`'s page went since request `id`, so the tab comes back to it. */
  notePreviewPage(threadId: ThreadId, page: PreviewPage): void;
  /**
   * Takes on a page the shell already holds for `threadId`, opened in another window, as this
   * window's without loading it again; the new request's id, or `undefined` when there was one.
   */
  adoptPreviewPage(
    threadId: ThreadId,
    url: string,
    driven?: boolean,
    webView?: string,
  ): number | undefined;
  /** Clears the tab's target if it is still request `id`. */
  consumePanelTarget(tab: TargetedTab, id: number): void;
  dismissPreview(): void;
}

export const useLayoutStore = create<LayoutState>()(
  persist(
    (set, get) => {
      const update = (fn: (grid: GridState) => GridState) => set((s) => ({ grid: fn(s.grid) }));

      return {
        reviewRequestsPlacement: "sidebar",
        reviewRequestsCollapsed: false,
        reviewRequestsGrouped: true,
        reviewRequestsCollapsedRepos: [],
        openPrsPlacement: "sidebar",
        openPrsCollapsed: false,
        openPrsGrouped: true,
        openPrsCollapsedRepos: [],
        overviewFolded: [],
        overviewUnfolded: [],
        overviewHidden: OVERVIEW_HIDDEN_BY_DEFAULT,
        doneGrouping: "date",
        diffLayout: "unified",
        diffTreeShown: true,
        diffWrap: true,
        diffIgnoreWhitespace: false,
        reviewWidth: undefined,
        reviewFocus: false,
        grid: EMPTY_GRID,
        paletteOpen: false,
        paletteQuery: "",
        paletteScope: undefined,
        overlayOpen: false,
        panelTargets: {},
        previewSuggestion: undefined,
        previewPages: {},
        prPanelTab: "overview",
        sidebarWidth: SIDEBAR_WIDTH.default,
        overviewSidebar: undefined,
        panelOpen: true,
        panelWidth: PANEL_WIDTH.default,
        panelTab: "diff",
        panelExpanded: false,
        panelPeek: false,
        workOpen: false,
        atOrchestrator: false,
        panelElsewhere: FIRST_WORK_PANEL,
        panelAskedFor: undefined,
        sidebarPeek: false,
        focusMode: false,
        windowWidth: typeof window === "undefined" ? 0 : window.innerWidth,
        threadInView: false,
        threadQuiet: false,
        page: "",
        overviewBeforeHide: undefined,

        setReviewRequestsPlacement: (reviewRequestsPlacement) => {
          if (reviewRequestsPlacement === "panel") {
            set({ reviewRequestsPlacement, panelOpen: true });
            get().revealPanel("reviews");
            return;
          }
          set((s) => ({
            reviewRequestsPlacement,
            ...(s.panelTab === "reviews" && s.openPrsPlacement !== "panel"
              ? { panelTab: "diff" as const }
              : {}),
          }));
        },
        toggleReviewRequestsCollapsed: () =>
          set((s) => ({ reviewRequestsCollapsed: !s.reviewRequestsCollapsed })),
        setReviewRequestsGrouped: (reviewRequestsGrouped) => set({ reviewRequestsGrouped }),
        toggleReviewRepoCollapsed: (repo) =>
          set((s) => ({
            reviewRequestsCollapsedRepos: s.reviewRequestsCollapsedRepos.includes(repo)
              ? s.reviewRequestsCollapsedRepos.filter((r) => r !== repo)
              : [...s.reviewRequestsCollapsedRepos, repo],
          })),
        setOpenPrsPlacement: (openPrsPlacement) => {
          if (openPrsPlacement === "panel") {
            set({ openPrsPlacement, panelOpen: true });
            get().revealPanel("reviews");
            return;
          }
          set((s) => ({
            openPrsPlacement,
            ...(s.panelTab === "reviews" && s.reviewRequestsPlacement !== "panel"
              ? { panelTab: "diff" as const }
              : {}),
          }));
        },
        toggleOpenPrsCollapsed: () => set((s) => ({ openPrsCollapsed: !s.openPrsCollapsed })),
        setOpenPrsGrouped: (openPrsGrouped) => set({ openPrsGrouped }),
        toggleOpenPrsRepoCollapsed: (repo) =>
          set((s) => ({
            openPrsCollapsedRepos: s.openPrsCollapsedRepos.includes(repo)
              ? s.openPrsCollapsedRepos.filter((r) => r !== repo)
              : [...s.openPrsCollapsedRepos, repo],
          })),
        setDiffLayout: (diffLayout) => set({ diffLayout }),
        toggleDiffTree: () => set((s) => ({ diffTreeShown: !s.diffTreeShown })),
        toggleDiffWrap: () => set((s) => ({ diffWrap: !s.diffWrap })),
        toggleDiffIgnoreWhitespace: () =>
          set((s) => ({ diffIgnoreWhitespace: !s.diffIgnoreWhitespace })),
        setReviewWidth: (width) =>
          set({ reviewWidth: clampWidth(width, PANEL_WIDTH), reviewFocus: false }),
        setReviewFocus: (reviewFocus) =>
          set((s) => (s.reviewFocus === reviewFocus ? {} : { reviewFocus })),
        toggleReviewFocus: () => {
          const s = get();
          if (fitShell(s).reviewFocus) {
            set({ reviewFocus: false });
            return;
          }
          set({ reviewFocus: true, panelExpanded: false });
          get().revealPanel(isReviewTab(s.panelTab) ? undefined : "diff");
        },
        openPalette: (query = "", scope) =>
          set({ paletteOpen: true, paletteQuery: query, paletteScope: scope }),
        closePalette: () => set({ paletteOpen: false, paletteQuery: "", paletteScope: undefined }),
        setOverlayOpen: (overlayOpen) => set({ overlayOpen }),
        setPreset: (preset) => update((grid) => withPreset(grid, preset)),
        openThread: (threadId) => update((grid) => openThreadIn(grid, threadId)),
        openInPane: (threadId, index) => update((grid) => assignPane(grid, index, threadId)),
        closePane: (index) => update((grid) => closePaneAt(grid, index)),
        focusPane: (index) => update((grid) => focusAt(grid, index)),
        moveFocus: (direction) => update((grid) => moveFocusIn(grid, direction)),
        cycleFocus: (delta) => update((grid) => cycleFocusIn(grid, delta)),
        swapPanes: (from, to) => update((grid) => swapPanes(grid, from, to)),
        toggleMaximize: () =>
          update((grid) =>
            grid.panes.length > 1 ? { ...grid, maximized: !grid.maximized } : grid,
          ),
        toggleSplit: (candidate) => update((grid) => toggleSplitIn(grid, candidate)),
        setFractions: (axis, fr) =>
          update((grid) => {
            const { cols, rows } = GRID_SHAPES[grid.preset];
            const valid =
              fr.length === (axis === "col" ? cols : rows) &&
              fr.every((f) => Number.isFinite(f) && f > 0);
            if (!valid) return grid;
            return axis === "col" ? { ...grid, colFr: [...fr] } : { ...grid, rowFr: [...fr] };
          }),
        resetFractions: () =>
          update((grid) =>
            grid.colFr === undefined && grid.rowFr === undefined
              ? grid
              : { ...grid, colFr: undefined, rowFr: undefined },
          ),
        setGrid: (grid) => set({ grid }),
        setSidebarWidth: (width) => set({ sidebarWidth: clampWidth(width, SIDEBAR_WIDTH) }),
        setPanelWidth: (width) => set({ panelWidth: clampWidth(width, PANEL_WIDTH) }),
        setPanelTab: (panelTab) =>
          set((s) => ({
            panelTab,
            ...reviewFocusFor(s, panelTab),
            ...(quietDiff({ ...s, panelTab }) && fitShell(s).panel !== "none"
              ? { panelPeek: true }
              : {}),
          })),
        setPrPanelTab: (prPanelTab) => set({ prPanelTab }),
        setPanel: ({ open, width, tab }) =>
          set((s) => {
            if (s.atOrchestrator)
              return {
                panelWidth: clampWidth(width, PANEL_WIDTH),
                panelElsewhere: { open, tab },
              };
            return {
              panelOpen: open,
              panelWidth: clampWidth(width, PANEL_WIDTH),
              panelTab: tab,
              panelExpanded: open && s.panelExpanded,
              ...reviewFocusFor(s, tab),
              ...(open ? {} : { reviewFocus: false }),
            };
          }),
        setPanelExpanded: (panelExpanded) =>
          set({ panelExpanded, ...(panelExpanded ? { reviewFocus: false } : {}) }),
        setFocusMode: (focusMode) =>
          set((s) => ({
            focusMode,
            panelExpanded: !focusMode && s.panelExpanded,
            reviewFocus: !focusMode && s.reviewFocus,
          })),
        setShellContext: (context) =>
          set((s) => {
            const {
              windowWidth,
              threadInView,
              threadQuiet,
              panelBarred,
              page,
              chatBusy,
              lightsInset,
            } = context;
            const kind = panelForKind(s, context);
            return s.lightsInset === lightsInset &&
              s.windowWidth === windowWidth &&
              s.threadInView === threadInView &&
              s.threadQuiet === threadQuiet &&
              s.panelBarred === panelBarred &&
              s.page === page &&
              s.chatBusy === chatBusy
              ? kind
              : {
                  windowWidth,
                  threadInView,
                  threadQuiet,
                  panelBarred,
                  page,
                  chatBusy,
                  lightsInset,
                  ...kind,
                  ...(s.page === page
                    ? {}
                    : {
                        panelPeek: false,
                        reviewFocus: false,
                        ...(s.panelPeek ? { panelExpanded: false } : {}),
                      }),
                };
          }),
        revealPanel: (tab, options) =>
          set((s) => {
            const patch = {
              focusMode: false,
              ...(tab === undefined ? {} : { panelTab: tab, ...reviewFocusFor(s, tab) }),
            };
            if (options?.thread) {
              const target = s.grid.panes[s.grid.focused] ?? undefined;
              const asked =
                tab === undefined || s.page === `/t/${target}` ? {} : { panelAskedFor: target };
              const next = {
                ...s,
                ...patch,
                threadInView: true,
                panelOpen: true,
                panelPeek: quietDiff({ ...s, ...patch }),
              };
              return {
                ...patch,
                ...asked,
                panelOpen: true,
                panelPeek: quietDiff({ ...s, ...patch }),
                panelExpanded: s.panelExpanded || !fitShell(next).panelRoom,
              };
            }
            const next = { ...s, ...patch };
            return fitShell(next).panel === "none" ? { ...patch, ...showPanelPatch(next) } : patch;
          }),
        setOverviewSidebar: (overviewSidebar) =>
          set((s) =>
            overviewSidebar !== "hidden"
              ? { overviewSidebar, overviewBeforeHide: undefined }
              : s.overviewSidebar === "hidden"
                ? {}
                : { overviewSidebar, overviewBeforeHide: s.overviewSidebar },
          ),
        toggleOverview: () =>
          set((s) => {
            const shown = s.overviewSidebar === "hidden" ? s.overviewBeforeHide : s.overviewSidebar;
            const fit = fitShell({ ...s, focusMode: false });
            if (s.focusMode) {
              const room = fitShell({ ...s, focusMode: false, overviewSidebar: shown });
              return {
                focusMode: false,
                overviewSidebar: shown,
                overviewBeforeHide: undefined,
                sidebarPeek: room.sidebar === "none",
              };
            }
            if (fit.sidebar !== "none") {
              return {
                overviewSidebar: "hidden",
                overviewBeforeHide: s.overviewSidebar,
                sidebarPeek: false,
              };
            }
            const room = fitShell({ ...s, overviewSidebar: shown });
            return {
              overviewSidebar: shown,
              overviewBeforeHide: undefined,
              sidebarPeek: room.sidebar === "none",
            };
          }),
        toggleOverviewSection: (section) =>
          set((s) => overviewFoldPatch(s, section, !overviewSectionFolded(s, section))),
        unfoldOverviewSection: (section) =>
          set((s) =>
            overviewSectionFolded(s, section) ? overviewFoldPatch(s, section, false) : {},
          ),
        setDoneGrouping: (doneGrouping) => set({ doneGrouping }),
        setOverviewHidden: (hidden) =>
          set((s) => {
            const next = OVERVIEW_OPTIONAL_SECTIONS.filter((section) => hidden.includes(section));
            const same =
              next.length === s.overviewHidden.length &&
              next.every((section, i) => s.overviewHidden[i] === section);
            return same ? {} : { overviewHidden: next };
          }),
        togglePanel: () =>
          set((s) => {
            if (s.panelBarred === true) return {};
            if (s.focusMode) return showPanelPatch({ ...s, focusMode: false });
            const fit = fitShell(s);
            if (fit.panel === "none") return showPanelPatch(s);
            if (s.panelPeek && (!s.threadInView || quietDiff(s))) {
              return { panelPeek: false, panelExpanded: false, reviewFocus: false };
            }
            if (fit.panel === "over" && !fit.panelRoom) return { panelExpanded: false };
            return { panelOpen: false, panelPeek: false, panelExpanded: false, reviewFocus: false };
          }),
        toggleFocusMode: () =>
          set((s) => ({ focusMode: !s.focusMode, panelExpanded: false, reviewFocus: false })),
        requestPanel: ({ threadId, panel, target, driven }, viewedThreadId, options) => {
          if (threadId !== viewedThreadId) return;
          const id = ++requestSeq;
          if (panel === "preview" && driven === true) {
            if (target === undefined) return;
            if (options?.previewPane !== true && options?.serverPage !== true) return;
            set((s) => ({
              previewPages: { ...s.previewPages, [threadId]: { id, url: target, driven: true } },
            }));
            get().revealPanel("preview");
            return;
          }
          if (panel === "preview") {
            const url = target === undefined ? undefined : loopbackUrl(target);
            const file = target === undefined ? undefined : previewFileTarget(target);
            if (!url && file !== undefined) {
              get().previewFile(threadId, file, { previewPane: options?.previewPane === true });
              return;
            }
            if (!url) return;
            if (options?.previewPane === true) {
              get().openPreview(threadId, url);
              return;
            }
            set({ previewSuggestion: { id, threadId, url } });
          } else {
            const elsewhere = panelRequestsElsewhere?.(threadId, panel) === true;
            if (!elsewhere) get().setPanelTab(panel);
            if (panel === "pr" && target !== undefined) set({ prPanelTab: "overview" });
            if (panel === "diff" || panel === "files" || panel === "pr") {
              set((s) => {
                const { [panel]: _previous, ...rest } = s.panelTargets;
                return {
                  panelTargets:
                    target === undefined ? rest : { ...rest, [panel]: { id, threadId, target } },
                };
              });
            }
            if (elsewhere) return;
          }
          get().revealPanel();
        },
        consumePanelTarget: (tab, id) =>
          set((s) => {
            if (s.panelTargets[tab]?.id !== id) return {};
            const { [tab]: _consumed, ...rest } = s.panelTargets;
            return { panelTargets: rest };
          }),
        dismissPreview: () => set({ previewSuggestion: undefined }),
        openPreview: (threadId, raw, options) => {
          const url = loopbackUrl(raw);
          if (url === undefined) return;
          set((s) => ({
            previewPages: { ...s.previewPages, [threadId]: { id: ++requestSeq, url } },
            previewSuggestion:
              s.previewSuggestion?.threadId === threadId ? undefined : s.previewSuggestion,
          }));
          get().revealPanel("preview", options);
        },
        openWebPreview: (threadId, raw) => {
          const url = loopbackUrl(raw) ?? webUrl(raw);
          if (url === undefined) return;
          set((s) => ({
            previewPages: { ...s.previewPages, [threadId]: { id: ++requestSeq, url, typed: true } },
          }));
          get().revealPanel("preview");
        },
        adoptPreviewPage: (threadId, url, driven, webView) => {
          if (get().previewPages[threadId] !== undefined) return undefined;
          const id = ++requestSeq;
          set((s) => ({
            previewPages: {
              ...s.previewPages,
              [threadId]: {
                id,
                url,
                ...(driven === true ? { driven } : {}),
                ...(webView === undefined ? {} : { webView }),
              },
            },
          }));
          return id;
        },
        previewFile: (threadId, target, { previewPane, thread, theme }) => {
          const id = ++requestSeq;
          const { path, fragment } = previewFileFragment(target);
          if (previewPane) {
            const at =
              previewFileKind(path) !== "html"
                ? ""
                : `${theme === undefined ? "" : `?theme=${theme}`}${fragment === undefined ? "" : `#${encodeURIComponent(fragment)}`}`;
            set((s) => ({
              previewPages: {
                ...s.previewPages,
                [threadId]: { id, url: "", file: path, ...(at === "" ? {} : { at }) },
              },
            }));
            get().revealPanel("preview", thread === undefined ? undefined : { thread });
            return;
          }
          set((s) => ({
            panelTargets: { ...s.panelTargets, files: { id, threadId, target: path } },
          }));
          get().revealPanel("files", thread === undefined ? undefined : { thread });
        },
        notePreviewPage: (threadId, page) =>
          set((s) => {
            const current = s.previewPages[threadId];
            if (current?.id !== page.id) return {};
            if (
              current.url === page.url &&
              current.webView === page.webView &&
              current.typed !== true
            )
              return {};
            const { typed: _typed, webView: _webView, ...rest } = current;
            const next: PreviewPage = {
              ...rest,
              url: page.url,
              ...(page.webView === undefined ? {} : { webView: page.webView }),
            };
            return { previewPages: { ...s.previewPages, [threadId]: next } };
          }),
      };
    },
    {
      name: "gram.layout",
      version: 1,
      storage: createJSONStorage(() => window.localStorage),
      partialize: ({
        sidebarWidth,
        panelOpen,
        panelWidth,
        panelTab,
        atOrchestrator,
        panelElsewhere,
        focusMode,
        overviewSidebar,
        overviewBeforeHide,
        overviewFolded,
        overviewUnfolded,
        overviewHidden,
        doneGrouping,
        reviewRequestsPlacement,
        reviewRequestsCollapsed,
        reviewRequestsGrouped,
        reviewRequestsCollapsedRepos,
        openPrsPlacement,
        openPrsCollapsed,
        openPrsGrouped,
        openPrsCollapsedRepos,
        diffLayout,
        diffTreeShown,
        diffWrap,
        diffIgnoreWhitespace,
        reviewWidth,
      }) => ({
        sidebarWidth,
        panelOpen,
        panelWidth,
        panelTab,
        atOrchestrator,
        panelElsewhere,
        focusMode,
        overviewSidebar,
        overviewBeforeHide,
        overviewFolded,
        overviewUnfolded,
        overviewHidden,
        doneGrouping,
        reviewRequestsPlacement,
        reviewRequestsCollapsed,
        reviewRequestsGrouped,
        reviewRequestsCollapsedRepos,
        openPrsPlacement,
        openPrsCollapsed,
        openPrsGrouped,
        openPrsCollapsedRepos,
        diffLayout,
        diffTreeShown,
        diffWrap,
        diffIgnoreWhitespace,
        reviewWidth,
      }),
      merge: (persisted, current) => ({
        ...current,
        ...sanitizeSidePanels(persisted),
        ...sanitizeReviewRequestsView(persisted),
        ...sanitizeOverviewView(persisted),
        ...sanitizeDiffView(persisted),
      }),
    },
  ),
);
