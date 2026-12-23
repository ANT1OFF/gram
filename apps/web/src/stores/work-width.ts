/** The Work list's width until the user drags the panel: room for a row's answers. */
export const WORK_LIST_WIDTH = 408;
const WORK_OPEN_SHARE = 0.6;
const WORK_OPEN_MIN = 960;

/** The width an open piece of work takes: its share of the window, once the chat has `chatMin`. */
export const openWorkWidth = (windowWidth: number, sidebarWidth: number, chatMin: number): number =>
  Math.min(
    windowWidth - sidebarWidth - chatMin,
    Math.max(WORK_OPEN_MIN, Math.round(windowWidth * WORK_OPEN_SHARE)),
  );
