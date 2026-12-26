import { useEffect, useSyncExternalStore } from "react";

import { retryUntilLoaded } from "@/lib/code-loads";
import { thisLinkIsConstrained } from "@/shell/constrained-link";

import type * as Markdown from "./markdown";

type MarkdownModule = typeof Markdown;

type MarkdownState = {
  readonly module?: MarkdownModule;
  readonly failed?: true;
  readonly plain?: true;
};

let state: MarkdownState = {};
let slow: boolean | undefined;
const slowLink = () => (slow ??= thisLinkIsConstrained());
let loading: Promise<MarkdownModule> | undefined;
const listeners = new Set<() => void>();

const set = (next: MarkdownState) => {
  state = next;
  for (const listener of listeners) listener();
};

/**
 * Loads streamdown and its highlighter once; the shell starts it after first paint, or over a slow
 * link the first transcript once its messages are in (`useMarkdown`). A failed load
 * (a chunk gone after an update) is tried again by the next caller, and for as long as any text on
 * screen waits for it: that text shows plain meanwhile, and as markdown once a try works.
 */
export const loadMarkdown = (): Promise<MarkdownModule> => {
  loading ??= import("./markdown").then(
    (module) => {
      set({ module });
      return module;
    },
    (error: unknown) => {
      loading = undefined;
      set({ failed: true });
      keepTrying();
      throw error;
    },
  );
  return loading;
};

let stopTrying: (() => void) | undefined;
const keepTrying = () => {
  if (listeners.size === 0) return;
  stopTrying ??= retryUntilLoaded(loadMarkdown);
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  const failedUnseen = state.failed === true && stopTrying === undefined;
  if (failedUnseen) loadMarkdown().catch(() => {});
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stopTrying?.();
    stopTrying = undefined;
  };
};

/**
 * The markdown renderer once it has loaded, starting the load if nothing has yet. Over a slow link,
 * where text shows plain until it arrives, `start` false holds the load back: a transcript holds it
 * until its messages are in, since the link carries one thing after another and the renderer's
 * fifth of a megabyte, asked for first, would arrive before them.
 */
export function useMarkdown(start = true): MarkdownState {
  const current = useSyncExternalStore(subscribe, snapshot);
  const missing = current.module === undefined && current.failed === undefined;
  const wanted = missing && (start || current.plain !== true);
  useEffect(() => {
    if (wanted) loadMarkdown().catch(() => {});
  }, [wanted]);
  return current;
}

const PLAIN: MarkdownState = { plain: true };
const snapshot = (): MarkdownState =>
  state.module === undefined && state.failed === undefined && slowLink() ? PLAIN : state;
