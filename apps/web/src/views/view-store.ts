import { create } from "zustand";

/**
 * Whether a route is a chat: a thread, or the landing that leads to one. Settings, Memory, Usage,
 * New and New workspace are pages of their own.
 */
export const chatRoute = (pathname: string): boolean =>
  pathname === "/" || pathname.startsWith("/t/");

export interface ViewState {
  /** One ask card and the status strip, over the whole window. Esc leaves it. */
  readonly quiet: boolean;
  /** The last chat route shown (`chatRoute`), which ⌘⌥1 goes back to from a page of its own. */
  readonly lastChat: string | undefined;
  setQuiet(quiet: boolean): void;
  toggleQuiet(): void;
  /** The route is now `pathname`. */
  routeChanged(pathname: string): void;
}

export const useViewStore = create<ViewState>()((set) => ({
  quiet: false,
  lastChat: undefined,
  setQuiet: (quiet) => set({ quiet }),
  toggleQuiet: () => set((s) => ({ quiet: !s.quiet })),
  routeChanged: (pathname) => {
    if (chatRoute(pathname)) set({ lastChat: pathname });
  },
}));
