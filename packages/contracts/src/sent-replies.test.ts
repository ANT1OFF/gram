import { describe, expect, it } from "vitest";
import type { ThreadId, TurnId, WorkspaceId } from "./ids.ts";
import type { OrchestrationDigest, WorkerState } from "./orchestration.ts";
import {
  closingWords,
  endedUnanswered,
  MESSAGE_USER,
  REPLY_REMINDER,
  replyDue,
  sendsReplies,
  sentMessageOf,
  turnReply,
  wordsToPerson,
} from "./sent-replies.ts";
import type { GramUIMessage } from "./ui-message.ts";

type Part = GramUIMessage["parts"][number];

const text = (words: string): Part => ({ type: "text", text: words });
const tool = (toolName: string, input: unknown = {}): Part => ({
  type: "dynamic-tool",
  toolName,
  toolCallId: `${toolName}-1`,
  state: "output-available",
  input,
  output: "ok",
});
const send = (words: string, more = false): Part =>
  tool(MESSAGE_USER, { text: words, ...(more ? { more } : {}) });
const refused = (words: string): Part => ({
  type: "dynamic-tool",
  toolName: MESSAGE_USER,
  toolCallId: "refused",
  state: "output-error",
  input: { text: words },
  errorText: "no",
});
const LOOK = tool("mcp__crm__search");

let made = 0;
const message = (
  role: GramUIMessage["role"],
  turn: string | undefined,
  parts: ReadonlyArray<Part>,
  metadata: GramUIMessage["metadata"] = {},
): GramUIMessage => ({
  id: `m${++made}`,
  role,
  parts: [...parts],
  metadata: { ...(turn === undefined ? {} : { turnId: turn as TurnId }), ...metadata },
});
const ask = (turn?: string) => message("user", turn, [text("How many?")]);
const reply = (turn: string | undefined, ...parts: ReadonlyArray<Part>) =>
  message("assistant", turn, parts);
const reminder = (turn: string) =>
  message("user", turn, [text(REPLY_REMINDER)], { author: "server" });

describe("sentMessageOf", () => {
  it("reads the message, its promise of another, and how the call stands", () => {
    expect(sentMessageOf(send("Twelve.", true))).toEqual({
      text: "Twelve.",
      more: true,
      state: "sent",
    });
    expect(sentMessageOf(refused("Twelve."))?.state).toBe("failed");
    expect(
      sentMessageOf({
        type: "dynamic-tool",
        toolName: MESSAGE_USER,
        toolCallId: "c",
        state: "input-streaming",
        input: undefined,
      }),
    ).toEqual({ text: "", more: false, state: "sending" });
    expect(sentMessageOf(LOOK)).toBeUndefined();
    expect(sentMessageOf(text("Twelve."))).toBeUndefined();
  });
});

const closing = (...parts: ReadonlyArray<Part>) => {
  const { closing: at, answered } = turnReply([reply("t", ...parts)]);
  return { part: at?.part, answered };
};

describe("turnReply", () => {
  it("takes a sent message as the answer, and what follows it as talk", () => {
    expect(closing(text("Looking."), LOOK, send("Twelve."))).toEqual({
      part: undefined,
      answered: true,
    });
    expect(closing(send("Twelve."), text("I've sent the count."))).toEqual({
      part: undefined,
      answered: true,
    });
    expect(closing(send("Twelve."), tool("mcp__gram__set_title"), text("Sent."))).toEqual({
      part: undefined,
      answered: true,
    });
  });

  it("falls back to the closing words of a turn that sent nothing", () => {
    expect(closing(text("Looking."), LOOK, text("Twelve."))).toEqual({ part: 2, answered: true });
    expect(closing(LOOK, refused("Twelve."), text("Twelve."))).toEqual({
      part: 2,
      answered: true,
    });
  });

  it("shows an answer left in plain words after a first message", () => {
    expect(closing(send("On it.", true), LOOK, text("Twelve."))).toEqual({
      part: 2,
      answered: true,
    });
    // The agent forgot to say that more would follow.
    expect(closing(send("On it."), LOOK, text("Twelve."))).toEqual({ part: 2, answered: true });
  });

  it("is unanswered when the agent stopped mid-way", () => {
    expect(closing(LOOK)).toEqual({ part: undefined, answered: false });
    expect(closing(text("Looking."), LOOK)).toEqual({ part: 0, answered: false });
    expect(closing(send("On it.", true), LOOK)).toEqual({ part: undefined, answered: false });
    expect(turnReply([])).toEqual({ closing: undefined, answered: false });
  });

  it("leaves a subagent's words and messages out", () => {
    const nested = message("assistant", "t", [send("From below.")], { parentToolUseId: "task" });
    expect(turnReply([reply("t", LOOK), nested]).answered).toBe(false);
  });
});

describe("replyDue", () => {
  it("is due once, for the last turn alone", () => {
    const answered = [ask("t1"), reply("t1", send("Twelve."))];
    expect(replyDue(answered)).toBe(false);
    const silent = [...answered, ask("t2"), reply("t2", LOOK)];
    expect(replyDue(silent)).toBe(true);
    expect(replyDue([...silent, reminder("t3"), reply("t3", LOOK)])).toBe(false);
    expect(replyDue([])).toBe(false);
  });

  it("isn't where the answer went to the conversation outside Gram it was asked in", () => {
    expect(replyDue([ask("t1"), reply("t1", LOOK, tool("mcp__gram__reply"))])).toBe(false);
  });

  it("isn't for a turn no person opened", () => {
    const digest = message("user", "t1", [text("A worker finished.")], { author: "server" });
    expect(replyDue([digest, reply("t1", LOOK)])).toBe(false);
    expect(replyDue([reply("t1", LOOK)])).toBe(false);
  });
});

describe("endedUnanswered", () => {
  it("still says so after the reminder went unanswered too", () => {
    const silent = [ask("t1"), reply("t1", LOOK)];
    expect(endedUnanswered(silent)).toBe(true);
    const reminded = [...silent, reminder("t2")];
    expect(endedUnanswered([...reminded, reply("t2", LOOK)])).toBe(true);
    expect(endedUnanswered([...reminded, reply("t2", send("Twelve."))])).toBe(false);
    expect(endedUnanswered([...reminded, reply("t2", send("A worker is on it.", true))])).toBe(
      false,
    );
  });
});

const told = send("I'll tell you when it's built.", true);

const owed = (...messages: ReadonlyArray<GramUIMessage>) => {
  expect(replyDue(messages)).toBe(endedUnanswered(messages));
  return replyDue(messages);
};

describe("an answer still owed", () => {
  it("carries into the turns the agent works on by itself", () => {
    const promised = [ask("t1"), reply("t1", told)];
    const resumed = message("user", "t2", [text("Continue.")], { author: "server" });
    expect(owed(...promised, reply("t2", LOOK))).toBe(true);
    expect(owed(...promised, reply("t2"))).toBe(true);
    expect(owed(...promised, resumed, reply("t2", LOOK))).toBe(true);
    expect(owed(...promised, reply("t2", send("Built.")))).toBe(false);
    expect(owed(...promised, reply("t2", send("Built.")), reply("t3", LOOK))).toBe(false);
  });

  it("knows a turn the agent started on its own, which names no turn", () => {
    const own = message("assistant", undefined, [LOOK], { initiator: "agent" });
    const promised = reply(undefined, told, tool("mcp__gram__schedule_wake"));
    expect(owed(ask("t1"), promised)).toBe(false);
    expect(owed(ask("t1"), promised, own)).toBe(true);
  });

  it("waits while work the person was told about will bring the thread back", () => {
    const wake = tool("mcp__gram__schedule_wake");
    expect(owed(ask("t1"), reply("t1", told, wake))).toBe(false);
    expect(owed(ask("t1"), reply("t1", told, tool("mcp__gram__spawn_worker")))).toBe(false);
    expect(owed(ask("t1"), reply("t1", text("I'll check back."), wake))).toBe(false);
    expect(owed(ask("t1"), reply("t1", wake))).toBe(true);
    expect(owed(ask("t1"), reply("t1", told, wake), reply("t2", LOOK))).toBe(true);
  });

  it("isn't by a turn a notice opened, which may end quietly", () => {
    const digest = message(
      "user",
      "t2",
      [text("A worker is running."), { type: "data-orchestration-digest", data: {} as never }],
      { author: "server" },
    );
    expect(owed(ask("t1"), reply("t1", told), digest, reply("t2", LOOK))).toBe(false);
  });

  it("still is after a notice's quiet turn, where they were told nothing before it", () => {
    const notice: Part = { type: "data-orchestration-digest", data: {} as never };
    const digest = (turn: string) =>
      message("user", turn, [text("A worker is running."), notice], { author: "server" });
    const silent = [ask("t1"), reply("t1", tool("mcp__gram__spawn_worker"))];
    expect(owed(...silent, digest("t2"), reply("t2", LOOK))).toBe(true);
    expect(owed(...silent, digest("t2"), reply("t2"), digest("t3"), reply("t3"))).toBe(true);
    expect(owed(...silent, digest("t2"), reply("t2", send("Built.")))).toBe(false);
    expect(owed(...silent, digest("t2"), reply("t2", text("Built.")))).toBe(false);
    expect(owed(ask("t1"), reply("t1", text("Twelve.")), digest("t2"), reply("t2"))).toBe(false);
    const error: Part = { type: "data-agent-error", data: {} as never };
    expect(owed(ask("t1"), reply("t1", LOOK, error), digest("t2"), reply("t2"))).toBe(false);
    const reminded = [...silent, reminder("t2"), reply("t2", LOOK), digest("t3"), reply("t3")];
    expect(replyDue(reminded)).toBe(false);
    expect(endedUnanswered(reminded)).toBe(true);
  });

  it("goes by the last thing the person wrote, also into a running turn", () => {
    const turn = [ask("t1"), reply("t1", send("Twelve.")), ask("t1")];
    expect(owed(...turn, reply("t1", LOOK))).toBe(true);
    expect(owed(...turn, reply("t1", text("Ten.")))).toBe(false);
  });

  it("isn't for a command that prints nothing, but is for one that worked", () => {
    const compact = message("user", "t1", [text("/compact")]);
    expect(owed(compact)).toBe(false);
    expect(owed(compact, reply("t1"))).toBe(false);
    const own = message("assistant", undefined, [LOOK], { initiator: "agent" });
    const later = message("user", "t2", [text("/compact")]);
    expect(owed(ask("t1"), reply("t1", send("Twelve.")), later, own)).toBe(false);
    expect(owed(ask("t1"), reply("t1", told), later, own)).toBe(true);
    const reminded = [ask("t1"), reply("t1", LOOK), reminder("t1b"), reply("t1b", LOOK)];
    expect(replyDue([...reminded, later, own])).toBe(false);
    expect(owed(ask("t1"), reply("t1", LOOK), later)).toBe(true);
    expect(endedUnanswered([...reminded, later])).toBe(true);
    expect(owed(message("user", "t1", [text("/review")]), reply("t1", LOOK))).toBe(true);
    expect(owed(message("user", "t1", [text("/etc/hosts is wrong")]))).toBe(true);
  });

  it("isn't where the turn failed, or only tidied up after its closing words", () => {
    const error: Part = { type: "data-agent-error", data: {} as never };
    expect(owed(ask("t1"), reply("t1", LOOK, error))).toBe(false);
    expect(owed(ask("t1"), reply("t1", LOOK, error), reply("t2", LOOK))).toBe(false);
    const resumed = message("user", "t2", [text("Continue.")], { author: "server" });
    expect(owed(ask("t1"), reply("t1", LOOK, error), resumed, reply("t2", LOOK))).toBe(true);
    for (const name of [
      "TodoWrite",
      "ToolSearch",
      "mcp__gram__send_file",
      "mcp__gram__memory_append",
    ])
      expect(owed(ask("t1"), reply("t1", text("Twelve."), tool(name))), name).toBe(false);
  });
});

describe("closingWords", () => {
  it("finds each finished turn's, and none for the turn still running", () => {
    const first = reply("t1", LOOK, text("Twelve."));
    const second = reply("t2", text("Looking."));
    const thread = [ask("t1"), first, ask("t2"), second];
    expect([...closingWords(thread, false)]).toEqual([
      [first.id, 1],
      [second.id, 0],
    ]);
    expect([...closingWords(thread, true)]).toEqual([[first.id, 1]]);
  });

  it("keeps a message steered into a turn inside it", () => {
    const early = reply("t1", text("Looking."), LOOK);
    const late = reply("t1", text("Twelve."));
    expect([...closingWords([ask("t1"), early, ask("t1"), late], false)]).toEqual([[late.id, 0]]);
  });

  it("shows an answer on each side of a message steered into the turn", () => {
    const plain = reply("t1", text("Twelve."));
    const late = reply("t1", text("Ten."));
    const steered = [ask("t1"), plain, ask("t1"), late];
    expect([...closingWords(steered, false).keys()]).toEqual([plain.id, late.id]);
    const sent = [ask("t1"), reply("t1", send("Twelve.")), ask("t1"), late];
    expect([...closingWords(sent, false).keys()]).toEqual([late.id]);
  });

  it("goes by the prompts where messages name no turn", () => {
    const first = reply(undefined, text("Twelve."));
    const second = reply(undefined, text("Ten."));
    const thread = [ask(), first, ask(), second];
    expect([...closingWords(thread, false).keys()]).toEqual([first.id, second.id]);
  });
});

const digest = (
  turn: string,
  to?: WorkerState,
  patch: Partial<OrchestrationDigest> = {},
): GramUIMessage =>
  message(
    "user",
    turn,
    [
      text("What changed."),
      {
        type: "data-orchestration-digest",
        data: {
          kind: "orchestration",
          variant: "digest",
          generation: 1,
          workspaceId: "w" as WorkspaceId,
          workspaceName: "Shop",
          reasons: [],
          changes:
            to === undefined
              ? []
              : [
                  {
                    threadId: "a" as ThreadId,
                    feature: "search",
                    title: "Speed up search",
                    from: "working",
                    to,
                  },
                ],
          reports: [],
          features: [],
          budget: { liveWorkers: 1, maxConcurrentWorkers: 4, costUsdToday: 0 },
          notes: [],
          ...patch,
        },
      },
    ],
    { author: "server" },
  );

const note = () => reply("t2", LOOK, text("Checks run again at 14:20."));
const shown = (first: GramUIMessage, opened: GramUIMessage, noted: GramUIMessage) =>
  closingWords([ask("t1"), first, opened, noted], false).has(noted.id);
const sends = () => reply("t1", send("On it."));
const old = () => reply("t1", text("On it."));

describe("closingWords after a digest", () => {
  it("leaves out an orchestrator's notes, but never a failure it sent nothing about", () => {
    expect(shown(sends(), digest("t2"), note())).toBe(false);
    expect(shown(sends(), digest("t2", "merged"), note())).toBe(false);
    expect(shown(sends(), digest("t2", undefined, { variant: "boot" }), note())).toBe(false);
    expect(shown(sends(), digest("t2", "error"), note())).toBe(true);
    expect(shown(sends(), digest("t2", "blocked"), note())).toBe(true);
  });

  it("in a conversation from before messages were sent, leaves out only what changed nothing", () => {
    expect(shown(old(), digest("t2"), note())).toBe(false);
    expect(shown(old(), digest("t2", "merged"), note())).toBe(true);
    expect(shown(old(), digest("t2", "needsUser"), note())).toBe(true);
    expect(shown(old(), digest("t2", "error"), note())).toBe(true);
    expect(shown(old(), digest("t2", undefined, { variant: "away" }), note())).toBe(true);
    const asked = reply("t2", tool("mcp__gram__ask_user"), text("I asked which one."));
    expect(shown(old(), digest("t2"), asked)).toBe(true);
  });

  it("judges every digest of a turn, also those steered into it", () => {
    for (const first of [sends(), old()]) {
      const failure = reply("t2", LOOK, text("The deploy failed."));
      const steered = [ask("t1"), first, digest("t2"), reply("t2", LOOK), digest("t2", "error")];
      expect(closingWords([...steered, failure], false).has(failure.id)).toBe(true);
      const quietLast = [...steered, digest("t2"), failure];
      expect(closingWords(quietLast, false).has(failure.id)).toBe(true);
      const sentBefore = [ask("t1"), first, digest("t2"), reply("t2", send("Search is live."))];
      const since = [...sentBefore, digest("t2", "error"), failure];
      expect(closingWords(since, false).has(failure.id)).toBe(true);
    }
  });

  it("tells a pause once, whichever turn brought it", () => {
    const paused = { paused: { reason: "budget" } } as unknown as Partial<OrchestrationDigest>;
    const noted = [reply("t2", text("Paused.")), reply("t3", text("Still paused."))] as const;
    const thread = [ask("t1"), sends(), digest("t2", undefined, paused), noted[0]];
    const words = closingWords([...thread, digest("t3", undefined, paused), noted[1]], false);
    expect(noted.map(({ id }) => words.has(id))).toEqual([true, false]);
  });

  it("keeps the words after a message that failed, a final step or a notification", () => {
    const beside = [
      refused("Search is live."),
      tool("mcp__gram__merge_when_ready"),
      tool("mcp__gram__notify_user"),
      tool("mcp__gram__forward_question"),
    ];
    for (const part of beside) {
      expect(shown(sends(), digest("t2"), reply("t2", part, text("Done.")))).toBe(true);
      expect(shown(old(), digest("t2"), reply("t2", part, text("Done.")))).toBe(true);
    }
  });

  it("before messages were sent, keeps what was said on a report or a question in triage", () => {
    const report = { reports: [{}] } as unknown as Partial<OrchestrationDigest>;
    const triage = { questions: { triage: [{}], closed: [] } } as unknown as typeof report;
    for (const patch of [report, triage]) {
      expect(shown(old(), digest("t2", undefined, patch), note())).toBe(true);
      expect(shown(sends(), digest("t2", undefined, patch), note())).toBe(false);
    }
  });

  it("shows the answer to a person who wrote into the digest's turn", () => {
    const answer = reply("t2", text("Tuesday."));
    const thread = [ask("t1"), sends(), digest("t2"), ask("t2"), answer];
    expect(closingWords(thread, false).has(answer.id)).toBe(true);
  });
});

describe("sendsReplies", () => {
  it("is every orchestrator but one whose profile leaves its closing words to its host", () => {
    expect(sendsReplies({ role: "orchestrator" })).toBe(true);
    expect(sendsReplies({})).toBe(false);
    expect(sendsReplies({ role: "orchestrator", profile: { charter: "" } })).toBe(false);
    expect(sendsReplies({ profile: { charter: "", replies: "sent" } })).toBe(true);
  });
});

describe("wordsToPerson", () => {
  it("reads what was sent, not the notes beside it, and an unmarked conversation whole", () => {
    const sent = reply("t1", text("Looking."), send("Twelve."), text("Sent the count."));
    const noted = reply("t2", text("Checks run again at 14:20."));
    const thread = [ask("t1"), sent, digest("t2"), noted];
    const said = wordsToPerson(thread);
    expect(thread.slice(0, 2).map(said)).toEqual(["How many?", "Twelve."]);
    expect(said(noted)).toBe("");
    const plain = reply("t1", text("Looking."), LOOK, text("Twelve."));
    expect(wordsToPerson([ask("t1"), plain])(plain)).toBe("Looking.\n\nTwelve.");
  });
});
