import { MessageId } from "@gram/contracts";
import { expect, it } from "vitest";
import { makeCodexMapper } from "./mapper.ts";
import type { ServerNotification } from "./protocol/ServerNotification.ts";

it("keeps a late error from a finished turn out of the next reply", () => {
  let n = 0;
  const mapper = makeCodexMapper({
    requestScope: "s",
    newMessageId: () => MessageId.make(`m${++n}`),
  });
  const turn = (id: string, method: "turn/started" | "turn/completed") =>
    mapper.map({
      method,
      params: {
        threadId: "thread",
        turn: { id, status: method === "turn/started" ? "inProgress" : "completed", error: null },
      },
    } as ServerNotification);
  turn("old", "turn/started");
  turn("old", "turn/completed");
  turn("new", "turn/started");
  const late = mapper.map({
    method: "error",
    params: {
      threadId: "thread",
      turnId: "old",
      willRetry: false,
      error: {
        message: "Failed",
        codexErrorInfo: "badRequest",
        additionalDetails: null,
        misalignment: null,
      },
    },
  });
  expect(turn("new", "turn/completed")).toContainEqual({ type: "turnEnd", reason: "completed" });
  expect(late).toEqual([]);
});
