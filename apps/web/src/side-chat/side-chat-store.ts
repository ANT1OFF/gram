import type { SideChatEvent, SideChatMessage, SideChatStatus, ThreadId } from "@gram/contracts";
import { create } from "zustand";

import { besideShown, useBesideStore } from "@/orchestration/beside-store";
import { fitShell, useLayoutStore } from "@/stores/layout";
import { useCommandViewStore } from "@/thread/command-view-store";

/** A thread's side chat as this window last heard of it. */
export interface SideChatView {
  readonly messages: readonly SideChatMessage[];
  readonly status: SideChatStatus;
  readonly unavailable?: string | undefined;
}

/** What is being asked: the words so far, and the passage they are about. */
export interface SideChatDraft {
  readonly text: string;
  readonly about?: string | undefined;
}

interface SideChatsState {
  readonly views: Readonly<Record<string, SideChatView>>;
  readonly drafts: Readonly<Record<string, SideChatDraft>>;
  readonly focus: number;
  heard(threadId: ThreadId, event: SideChatEvent): void;
  setDraft(threadId: ThreadId, draft: SideChatDraft): void;
}

const NO_DRAFT: SideChatDraft = { text: "" };

const withMessage = (view: SideChatView, message: SideChatMessage): SideChatView => {
  const at = view.messages.findIndex((each) => each.id === message.id);
  return {
    ...view,
    messages: at < 0 ? [...view.messages, message] : view.messages.with(at, message),
  };
};

/** Kept while switching threads and tabs, not across a reload: the server has the side chat. */
export const useSideChatStore = create<SideChatsState>()((set) => ({
  views: {},
  drafts: {},
  focus: 0,
  heard: (threadId, event) =>
    set((s) => {
      const view = s.views[threadId];
      if (event.type === "state") {
        const { messages, status, unavailable } = event;
        return { views: { ...s.views, [threadId]: { messages, status, unavailable } } };
      }
      if (view === undefined) return s;
      return { views: { ...s.views, [threadId]: withMessage(view, event.message) } };
    }),
  setDraft: (threadId, draft) => set((s) => ({ drafts: { ...s.drafts, [threadId]: draft } })),
}));

export const useSideChatDraft = (threadId: ThreadId): SideChatDraft =>
  useSideChatStore((s) => s.drafts[threadId] ?? NO_DRAFT);

const tabShown = (s: ReturnType<typeof useLayoutStore.getState>): boolean =>
  s.panelTab === "sideChat" && fitShell(s).panel !== "none";
const commandShown = (s: ReturnType<typeof useCommandViewStore.getState>): boolean =>
  s.shown && s.open !== undefined;

/** Whether the panel shows the side chat now. */
export const useSideChatShown = (): boolean => {
  const tab = useLayoutStore(tabShown);
  const command = useCommandViewStore(commandShown);
  const beside = useBesideStore((s) => besideShown(s) !== undefined);
  return tab && !command && !beside;
};

/** Shows the side chat of the thread in view, with the cursor in its question; `about` is quoted. */
export function openSideChat(threadId: ThreadId, about?: string): void {
  const { drafts, setDraft } = useSideChatStore.getState();
  if (about !== undefined) setDraft(threadId, { text: drafts[threadId]?.text ?? "", about });
  useCommandViewStore.getState().setShown(false);
  useBesideStore.getState().setShown(false);
  useLayoutStore.getState().revealPanel("sideChat", { thread: true });
  useSideChatStore.setState((s) => ({ focus: s.focus + 1 }));
}

/** The shortcut and the title bar's button: the side chat, or the panel gone when it shows. */
export function toggleSideChat(threadId: ThreadId): void {
  const shown =
    tabShown(useLayoutStore.getState()) &&
    !commandShown(useCommandViewStore.getState()) &&
    besideShown(useBesideStore.getState()) === undefined;
  if (shown) useLayoutStore.getState().togglePanel();
  else openSideChat(threadId);
}
