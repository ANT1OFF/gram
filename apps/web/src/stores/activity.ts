import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

/** The two kinds of transcript, each with its own choice: an orchestrator's chat, and any other. */
export type ActivityScope = "orchestrator" | "thread";

/** What each kind shows until the reader chooses: an orchestrator's chat is for its person. */
export const ACTIVITY_DEFAULT: Readonly<Record<ActivityScope, boolean>> = {
  orchestrator: false,
  thread: true,
};

interface ActivityState extends Readonly<Record<ActivityScope, boolean>> {
  set(scope: ActivityScope, shown: boolean): void;
}

const beforeActivity = (): boolean => {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem("gram.conversationOnly") ?? "null");
    return JSON.stringify(kept).includes('"on":true');
  } catch {
    return false;
  }
};

/**
 * "Show activity": whether a transcript shows how the agent works (tool calls, reasoning, and an
 * orchestrator's coordination) or only what was said and what needs the reader. Kept across
 * launches. Only the view changes: the thread, its trace and its panels hold the same work.
 */
export const useActivity = create<ActivityState>()(
  persist(
    (set) => ({
      ...ACTIVITY_DEFAULT,
      thread: ACTIVITY_DEFAULT.thread && !beforeActivity(),
      set: (scope, shown) => set({ [scope]: shown }),
    }),
    {
      name: "gram.activity",
      version: 1,
      storage: createJSONStorage(() => globalThis.localStorage),
      partialize: ({ orchestrator, thread }) => ({ orchestrator, thread }),
    },
  ),
);
