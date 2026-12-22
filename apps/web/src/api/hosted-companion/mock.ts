import type {
  HostedCompanionConversation,
  HostedCompanionEvent,
  HostedCompanionProblem,
  HostedCompanionSay,
  HostedCompanionTarget,
  HostedCompanionView,
} from "@gram/contracts";

import { createChannel } from "../channel";
import type { HostedCompanionApi } from "./types";

const ORIGIN = "https://hosted.example.com";

const TARGET: HostedCompanionTarget = {
  origin: ORIGIN,
  server: "Example",
  workspaceId: "hw-acme",
  workspace: "Acme",
  organisation: "Acme Inc",
};

const VIEW: HostedCompanionView = {
  name: "Juno",
  figure: "sprout",
  started: true,
  page: `${ORIGIN}/w/hw-acme/companion`,
  headline: { pose: "needs", text: "One thing needs you" },
  needs: [
    {
      id: "ask-1",
      kind: "ask",
      title: "Send the September invoices to 14 customers",
      note: "They go out from billing@acme.example once you approve.",
      status: "Approval",
      under: "Close the September books",
    },
  ],
  now: [
    {
      id: "goal-1",
      kind: "goal",
      title: "Close the September books",
      progress: { done: 3, of: 5 },
    },
    {
      id: "task-1",
      kind: "task",
      title: "Match bank lines to receipts",
      status: "Working",
      under: "Close the September books",
    },
  ],
  next: [
    {
      id: "task-2",
      kind: "task",
      title: "Write the month's summary",
      note: "Waits for the bank lines.",
      status: "Waiting",
    },
  ],
  finished: [
    {
      id: "task-3",
      kind: "task",
      title: "Collect missing receipts",
      note: "11 of 11 came in.",
      status: "Accepted",
    },
  ],
};

const CONVERSATION: HostedCompanionConversation = {
  working: false,
  more: true,
  messages: [
    {
      id: "hm-1",
      role: "user",
      at: "2026-10-01T07:58:00.000Z",
      text: "Close September for me. Ask before anything leaves the company.",
      origin: { kind: "chat", name: "Bookkeeping", threadId: "ht-9", by: "person" },
    },
    {
      id: "hm-2",
      role: "assistant",
      at: "2026-10-01T08:12:00.000Z",
      text: "The receipts are in and I'm matching the bank lines now. **14 invoices** are ready to send; I need your approval for those.",
    },
  ],
};

export interface HostedCompanionScene {
  readonly targets?: readonly HostedCompanionTarget[];
  /** Who is signed in there. */
  readonly account?: string;
  readonly view?: Partial<HostedCompanionView>;
  readonly conversation?: Partial<HostedCompanionConversation>;
  readonly problem?: HostedCompanionProblem | undefined;
  /** Why the next messages aren't taken. */
  readonly refuses?: string | undefined;
}

export interface HostedCompanionMockControls {
  /** Dev and e2e hook: puts a hosted companion in reach, or changes the one that is. */
  simulateHostedCompanion(scene?: HostedCompanionScene): void;
  /** Every message sent to it, refused ones too. */
  readonly hostedCompanionTold: HostedCompanionSay[];
}

/**
 * The mock server's hosted companion: none until one is staged. Like the real one it keeps one
 * conversation, takes a `key` once, and answers what it is told.
 */
export const createHostedCompanionMock = (): HostedCompanionApi & HostedCompanionMockControls => {
  let targets: readonly HostedCompanionTarget[] = [];
  let account = "account-ada";
  let view = VIEW;
  let conversation = CONVERSATION;
  let problem: HostedCompanionProblem | undefined;
  let refuses: string | undefined;
  const watchers = new Set<(event: HostedCompanionEvent) => void>();
  const hostedCompanionTold: HostedCompanionSay[] = [];
  const event = (): HostedCompanionEvent =>
    problem === undefined
      ? { type: "seen", account, view, conversation }
      : { type: "problem", problem };
  const tell = () => {
    for (const send of watchers) send(event());
  };
  const add = (role: "user" | "assistant", text: string, extra: object = {}) => {
    conversation = {
      ...conversation,
      messages: [
        ...conversation.messages,
        {
          id: `hm-${conversation.messages.length + 1}`,
          role,
          at: new Date().toISOString(),
          text,
          ...extra,
        },
      ],
    };
  };
  return {
    hostedCompanions: async () => targets,
    hostedCompanionFeed: (_where, signal) => {
      const send = (next: HostedCompanionEvent) => channel.push(next);
      const channel = createChannel<HostedCompanionEvent>(signal, () => watchers.delete(send));
      if (!channel.closed) {
        watchers.add(send);
        send(event());
      }
      return channel;
    },
    tellHostedCompanion: async (say) => {
      const again = hostedCompanionTold.some((each) => each.key === say.key);
      hostedCompanionTold.push(say);
      if (refuses !== undefined) throw new Error(refuses);
      if (again && conversation.messages.some((each) => each.text === say.text)) return;
      add("user", say.text, { origin: { kind: "app", name: "Gram on this computer" } });
      conversation = { ...conversation, working: true };
      tell();
      queueMicrotask(() => {
        add("assistant", `On it: ${say.text}`);
        conversation = { ...conversation, working: false };
        tell();
      });
    },
    simulateHostedCompanion: (scene = {}) => {
      targets = scene.targets ?? [TARGET];
      account = scene.account ?? account;
      view = { ...view, ...scene.view };
      conversation = { ...conversation, ...scene.conversation };
      problem = scene.problem;
      refuses = scene.refuses;
      tell();
    },
    hostedCompanionTold,
  };
};
