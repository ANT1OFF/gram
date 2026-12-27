import type { ApprovalRequest, RequestId, ThreadId, WorkspaceId } from "@gram/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Api } from "@/api/types";

import { holdAnswer, holdOneAnswer } from "./ask-answer";
import { askOf, asksOf, memoryAskOf } from "./ask-model";
import { hiddenIds, UNDO_MS, useAskStackStore } from "./ask-stack-store";
import { groupInbox, type InboxEntry } from "./inbox-model";

const push = (id: string): ApprovalRequest => ({
  kind: "approval",
  id: id as RequestId,
  toolName: "Bash",
  displayName: "Bash",
  input: { command: "git push -u origin feat/mail-trigger" },
  suggestions: [],
});

const entry = (id: string): InboxEntry => ({
  threadId: `t-${id}` as ThreadId,
  title: id,
  feature: "mail",
  request: push(`r-${id}`),
});

beforeEach(() => {
  vi.useFakeTimers();
  useAskStackStore.setState({ held: [], sent: {}, problems: {}, replies: {} });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("answering an ask from outside the stack", () => {
  it("goes through the stack's hold: hidden at once, sent once after undo time", async () => {
    const groups = groupInbox([entry("a"), entry("b"), entry("c")]);
    const ask = askOf(groups[0]!);
    const respondMany = vi.fn(async (answers: Parameters<Api["respondMany"]>[0]) =>
      answers.map((a) => ({ threadId: a.threadId, requestId: a.requestId, ok: true as const })),
    );
    const api = { respondMany } as unknown as Api;
    const allow = ask.options[0]!;
    if (allow.action.kind !== "group") throw new Error("not an Allow");

    holdAnswer(api, ask, allow.done, allow.action, () => {});

    // Gone from every view that reads the stack's asks, before anything is sent.
    const hidden = hiddenIds(useAskStackStore.getState());
    expect(asksOf({ groups, hidden })).toEqual([]);
    expect(useAskStackStore.getState().held.map((h) => h.done)).toEqual(["Allowed 3 once"]);
    expect(respondMany).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(respondMany).toHaveBeenCalledTimes(1);
    expect(respondMany.mock.calls[0]![0].map((a) => [a.requestId, a.answer])).toEqual(
      ["r-a", "r-b", "r-c"].map((id) => [
        id,
        { kind: "approval", decision: "allow", scope: "once" },
      ]),
    );
    expect(asksOf({ groups, hidden: hiddenIds(useAskStackStore.getState()) })).toEqual([]);
  });

  it("can still be taken back in the stack before it goes out", async () => {
    const groups = groupInbox([entry("a")]);
    const ask = askOf(groups[0]!);
    const respondMany = vi.fn();
    const allow = ask.options[0]!;
    if (allow.action.kind !== "group") throw new Error("not an Allow");
    holdAnswer({ respondMany } as unknown as Api, ask, allow.done, allow.action, () => {});
    expect(useAskStackStore.getState().undo()?.key).toBe(ask.key);
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(respondMany).not.toHaveBeenCalled();
    expect(asksOf({ groups, hidden: hiddenIds(useAskStackStore.getState()) })).toHaveLength(1);
  });

  it("answers one member of a group alone, and the others still wait as their own ask", async () => {
    const groups = groupInbox([entry("a"), entry("b"), entry("c")]);
    const respondMany = vi.fn(async (answers: Parameters<Api["respondMany"]>[0]) =>
      answers.map((a) => ({ threadId: a.threadId, requestId: a.requestId, ok: true as const })),
    );

    holdOneAnswer({ respondMany } as unknown as Api, groups[0]!.entries[1]!, "deny");

    const left = asksOf({ groups, hidden: hiddenIds(useAskStackStore.getState()) });
    expect(left.map((ask) => ask.ids)).toEqual([["r-a", "r-c"]]);
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(respondMany.mock.calls.flatMap(([answers]) => answers.map((a) => a.requestId))).toEqual([
      "r-b",
    ]);
    expect(respondMany.mock.calls[0]![0][0]!.answer).toMatchObject({ decision: "deny" });
  });
});

describe("answering an orchestrator's question", () => {
  const ORCHESTRATOR = "t-o" as ThreadId;
  const question = { id: "Q1", text: "Keep both?", options: [{ label: "Yes" }] };
  const answered = async (site: object | undefined, orchestrator?: ThreadId) => {
    vi.stubGlobal("window", { gramHostedSite: site });
    const answerQuestion = vi.fn(async (..._sent: Parameters<Api["answerQuestion"]>) => ({}));
    const ask = memoryAskOf("w1" as WorkspaceId, question as never, orchestrator);
    const yes = ask.options[0]!;
    if (yes.action.kind !== "memory") throw new Error("not an answer");
    holdAnswer({ answerQuestion } as unknown as Api, ask, yes.done, yes.action, () => {});
    return { answerQuestion, sent: () => vi.advanceTimersByTimeAsync(UNDO_MS) };
  };
  const plain = { workspaceId: "w1", questionId: "Q1", question: "Keep both?", answer: "Yes" };

  it("asks the desktop app for its note at the click, and sends it with the answer", async () => {
    const grant = { grant: {}, signature: "s" };
    const turnNote = vi.fn(async () => ({ grant }));
    const { answerQuestion, sent } = await answered({ turnNote }, ORCHESTRATOR);
    // The app gives one only for a gesture just made, and the answer waits longer to be undone.
    await vi.waitFor(() => expect(turnNote).toHaveBeenCalledWith(ORCHESTRATOR));
    expect(useAskStackStore.getState().held).toHaveLength(1);
    expect(answerQuestion).not.toHaveBeenCalled();
    await sent();
    expect(turnNote).toHaveBeenCalledTimes(1);
    expect(answerQuestion.mock.calls).toEqual([[plain, { deviceGrant: grant }]]);
  });

  it("sends an answer from a browser with no such note", async () => {
    const { answerQuestion, sent } = await answered(undefined, ORCHESTRATOR);
    await sent();
    expect(answerQuestion.mock.calls).toEqual([[plain, {}]]);
  });
});
