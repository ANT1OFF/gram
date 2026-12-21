import { describe, expect, it } from "vitest";
import type { TurnId } from "./ids.ts";
import {
  closingWords,
  endedUnanswered,
  MESSAGE_USER,
  REPLY_REMINDER,
  replyDue,
  sentMessageOf,
  turnReply,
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

  it("goes by the prompts where messages name no turn", () => {
    const first = reply(undefined, text("Twelve."));
    const second = reply(undefined, text("Ten."));
    const thread = [ask(), first, ask(), second];
    expect([...closingWords(thread, false).keys()]).toEqual([first.id, second.id]);
  });
});
