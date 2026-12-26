// An answer over HTTP from a window's sign-in reaches the card's check as the window's, so a card
// that sets up what lasts (`lasting`) is declined there and never approved.

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "../platform/unstable.ts";
import { reachRefusal } from "../runtime/answer-reach.ts";
import { WINDOW_REFUSAL } from "../rpc/window-reach.ts";
import { type AskAnswerDeps, answerAsk } from "./ask-answer.ts";

const answered = (window: boolean, decision: "allow" | "deny") =>
  Effect.gen(function* () {
    const refusals: Array<string | undefined> = [];
    const respond: AskAnswerDeps["runtimes"]["respond"] = (_threadId, _requestId, answer) =>
      Effect.gen(function* () {
        if (answer.kind === "approval")
          refusals.push(yield* reachRefusal("lasting", answer.decision));
      });
    const deps = {
      runtimes: { respond },
      store: { addThreadWords: () => Effect.void, appendActorEvents: () => Effect.void },
    } as unknown as AskAnswerDeps;
    const body = JSON.stringify({
      threadId: "t-1",
      requestId: "r1",
      answer: { kind: "approval", decision, scope: "once" },
      shown: "card-a",
    });
    const request = HttpServerRequest.fromWeb(
      new Request("http://127.0.0.1/asks/answer", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(body)),
        },
        body,
      }),
    );
    const actor = { id: "p-1", name: "P", role: "member" as const };
    yield* answerAsk(deps, request, window ? { ...actor, window: true } : actor, "signed");
    return refusals;
  });

describe("a window's answer to a lasting card", () => {
  it.effect("is checked as the window's: declined, never approved", () =>
    Effect.gen(function* () {
      expect(yield* answered(true, "allow")).toEqual([WINDOW_REFUSAL]);
      expect(yield* answered(true, "deny")).toEqual([undefined]);
      expect(yield* answered(false, "allow")).toEqual([undefined]);
    }),
  );
});
