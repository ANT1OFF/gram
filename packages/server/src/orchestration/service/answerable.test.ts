import type { PendingRequest, RequestId } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { answerableForUser } from "./answerable.ts";

const question: PendingRequest = {
  kind: "question",
  id: "q1" as RequestId,
  questions: [{ question: "Which port?", header: "Port", options: [], multiSelect: false }],
};

describe("what an orchestrator may answer for the user", () => {
  it("answers a worker's plain question, and never an agent's form, an approval or a plan", () => {
    expect(answerableForUser(question)).toEqual({ question });
    expect(answerableForUser({ ...question, personOnly: true })).toEqual({
      refused: expect.stringMatching(/^person_only: /),
    });
    expect(answerableForUser({ kind: "plan", id: "p1" as RequestId, plan: "1. Do it." })).toEqual({
      refused: expect.stringMatching(/^wrong_kind: That request is a plan/),
    });
  });
});
