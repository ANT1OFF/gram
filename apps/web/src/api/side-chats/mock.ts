import {
  InvalidState,
  type SideChatEvent,
  type SideChatLook,
  type SideChatMessage,
  type SideChatStatus,
  type ThreadId,
} from "@gram/contracts";

import { createChannel, type Channel } from "../channel";
import type { MockWorld } from "../mock-world";
import type { SideChatsApi } from "./types";

const LOOKS: readonly SideChatLook[] = [
  { tool: "Read", target: "src/retry.ts" },
  { tool: "Grep", target: "backoff" },
  { tool: "Read", target: "src/retry.test.ts" },
];

const answerTo = (question: string): readonly string[] =>
  [
    `You asked: “${question}”. `,
    "The retry waits longer after each failure and gives up after the fifth, ",
    "so one slow answer doesn't fail the whole run.\n\n",
    "- `retry` doubles the wait each time\n",
    "- `src/retry.test.ts` covers the last attempt\n\n",
    "The thread is still working on the timer the test uses.",
  ] as const;

interface Side {
  messages: readonly SideChatMessage[];
  status: SideChatStatus;
  run: number;
  readonly watchers: Set<Channel<SideChatEvent>>;
}

/**
 * The mock server's side chats: each question is answered from a script, in steps, whatever the
 * thread is doing. One with "/wait" in it waits at the gate `side-chat`. An agent that isn't Claude Code or Codex has none, as on the server.
 */
export const createSideChatsMock = (world: MockWorld): SideChatsApi => {
  const sides = new Map<ThreadId, Side>();
  const sideOf = (threadId: ThreadId): Side => {
    world.summary(threadId);
    const known = sides.get(threadId);
    if (known !== undefined) return known;
    const side: Side = { messages: [], status: "idle", run: 0, watchers: new Set() };
    sides.set(threadId, side);
    return side;
  };
  const refusal = (threadId: ThreadId): string | undefined => {
    const { agent } = world.summary(threadId).thread.model;
    return agent === "claude" || agent === "codex" || agent === "opencode"
      ? undefined
      : "Side chats work with Claude Code, Codex and OpenCode for now.";
  };
  const stateOf = (threadId: ThreadId, side: Side): SideChatEvent => {
    const unavailable = refusal(threadId);
    return {
      type: "state",
      messages: side.messages,
      status: side.status,
      ...(unavailable === undefined ? {} : { unavailable }),
    };
  };
  const tell = (threadId: ThreadId, side: Side) => {
    const state = stateOf(threadId, side);
    for (const watcher of side.watchers) watcher.push(state);
  };
  const put = (side: Side, message: SideChatMessage) => {
    side.messages = [...side.messages.filter((each) => each.id !== message.id), message];
  };
  const answer = async (threadId: ThreadId, side: Side, question: string) => {
    const run = side.run;
    let message: SideChatMessage = {
      id: world.ids(),
      role: "assistant",
      text: "",
      at: Date.now(),
    };
    const step = async (change: Partial<SideChatMessage>) => {
      await world.delay(250);
      if (side.run !== run) return false;
      message = { ...message, ...change };
      put(side, message);
      for (const watcher of side.watchers) watcher.push({ type: "message", message });
      return true;
    };
    await world.delay(400);
    if (side.run !== run) return;
    side.status = "answering";
    put(side, message);
    tell(threadId, side);
    if (question.includes("/wait")) await world.gate("side-chat");
    for (let i = 1; i <= LOOKS.length; i++) if (!(await step({ looks: LOOKS.slice(0, i) }))) return;
    for (const words of answerTo(question))
      if (!(await step({ text: message.text + words }))) return;
    side.status = "idle";
    tell(threadId, side);
  };
  return {
    sideChatFeed: (threadId, signal) => {
      const side = sideOf(threadId);
      const channel = createChannel<SideChatEvent>(signal, () => side.watchers.delete(channel));
      if (!channel.closed) {
        side.watchers.add(channel);
        channel.push(stateOf(threadId, side));
      }
      return channel;
    },
    askSideChat: async (threadId, { text, about }) => {
      const side = sideOf(threadId);
      await world.delay(20);
      const refused = refusal(threadId);
      if (refused !== undefined || side.status !== "idle")
        throw new InvalidState({
          message: refused ?? "The side chat is still answering.",
          threadId,
        });
      put(side, {
        id: world.ids(),
        role: "user",
        text,
        ...(about === undefined ? {} : { about }),
        at: Date.now(),
      });
      side.status = "starting";
      side.run += 1;
      tell(threadId, side);
      void answer(threadId, side, text);
    },
    stopSideChat: async (threadId) => {
      const side = sideOf(threadId);
      await world.delay(20);
      if (side.status === "idle") return;
      side.run += 1;
      side.status = "idle";
      const last = side.messages.at(-1);
      put(
        side,
        last?.role === "assistant"
          ? { ...last, ended: { kind: "stopped" } }
          : {
              id: world.ids(),
              role: "assistant",
              text: "",
              ended: { kind: "stopped" },
              at: Date.now(),
            },
      );
      tell(threadId, side);
    },
    clearSideChat: async (threadId) => {
      const side = sideOf(threadId);
      await world.delay(20);
      side.run += 1;
      side.status = "idle";
      side.messages = [];
      tell(threadId, side);
    },
  };
};
