import {
  VIEW_RENEW_MS,
  viewHostMessage,
  viewInput,
  type BrowserViewEvent,
  type ViewControl,
  type ViewInput,
} from "@gram/contracts";

import type { PaneViewPort } from "./pane-port.ts";

export type ViewEvent = BrowserViewEvent;
type PageEvent = Extract<ViewEvent, { type: "page" }>;

export interface BrowserViews {
  /** Watches `threadId`'s page: what it is now at once, then each change and frame. Returns the end. */
  watch(threadId: string, listener: (event: ViewEvent) => void): () => void;
  input(threadId: string, inputs: ReadonlyArray<ViewInput>): void;
  control(threadId: string, op: ViewControl): void;
}

interface Watched {
  readonly listeners: Set<(event: ViewEvent) => void>;
  page: PageEvent;
  frame: Extract<ViewEvent, { type: "frame" }> | undefined;
  heard: boolean;
  renew: ReturnType<typeof setInterval>;
}

const NO_PAGE: PageEvent = { type: "page", page: null };

export const createBrowserViews = (
  port: PaneViewPort,
  renewMs: number = VIEW_RENEW_MS,
): BrowserViews => {
  const threads = new Map<string, Watched>();
  const tell = (watched: Watched, event: ViewEvent) => {
    for (const listener of Array.from(watched.listeners)) listener(event);
  };
  port.on((raw) => {
    const message = viewHostMessage(raw);
    if (message === undefined) return;
    const watched = threads.get(message.threadId);
    if (watched === undefined) return;
    watched.heard = true;
    if (message.type === "pane.view.page") {
      const { page, status } = message;
      watched.page = { type: "page", page, ...(status === undefined ? {} : { status }) };
      if (page === null) watched.frame = undefined;
      tell(watched, watched.page);
      return;
    }
    const { jpeg, width, height } = message;
    watched.frame = { type: "frame", jpeg, width, height };
    tell(watched, watched.frame);
  });
  port.onStopped(() => {
    for (const watched of threads.values()) {
      watched.heard = false;
      watched.page = NO_PAGE;
      watched.frame = undefined;
      tell(watched, NO_PAGE);
    }
  });
  return {
    watch: (threadId, listener) => {
      let watched = threads.get(threadId);
      if (watched === undefined) {
        const ask = (fresh = false) =>
          port.post({ type: "pane.view.watch", threadId, ...(fresh ? { fresh } : {}) });
        const made: Watched = {
          listeners: new Set(),
          page: NO_PAGE,
          frame: undefined,
          heard: false,
          renew: setInterval(() => {
            ask(!made.heard);
            tell(made, made.page);
          }, renewMs),
        };
        watched = made;
        threads.set(threadId, made);
        ask(true);
      }
      const entry = watched;
      entry.listeners.add(listener);
      listener(entry.page);
      if (entry.frame !== undefined) listener(entry.frame);
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size > 0 || threads.get(threadId) !== entry) return;
        clearInterval(entry.renew);
        threads.delete(threadId);
      };
    },
    input: (threadId, inputs) => {
      if (!threads.has(threadId)) return;
      const checked = inputs.flatMap((each) => viewInput(each) ?? []);
      if (checked.length > 0) port.post({ type: "pane.view.input", threadId, inputs: checked });
    },
    control: (threadId, op) => {
      if (threads.has(threadId)) port.post({ type: "pane.view.control", threadId, op });
    },
  };
};
