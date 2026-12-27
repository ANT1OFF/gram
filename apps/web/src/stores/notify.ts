import { useThreadsStore } from "./threads";

/** Tells the person something in a toast, from this page alone. */
export const notify = (kind: "info" | "error", title: string, body: string): void =>
  useThreadsStore.getState().applyEvent({ type: "notify", kind, title, body });
