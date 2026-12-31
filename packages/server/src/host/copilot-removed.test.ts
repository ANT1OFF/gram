import { ThreadId, type UserInput } from "@gram/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { AgentHosts } from "../runtime/agent-hosts.ts";
import { HOST_FEATURES } from "./protocol.ts";
import { COPILOT_REMOVED, openRefusal, readableBy } from "./session-gates.ts";

const hello = { capabilities: [], features: HOST_FEATURES } as unknown as Parameters<
  typeof openRefusal
>[0];
const open = (agent: "claude" | "copilot") => ({
  handle: "h-1",
  agent,
  threadId: ThreadId.make("t-1"),
  cwd: "/work",
});

const limit = (agent: string, window: string) => ({ agent, window, usedPct: 40 });

describe("a thread made when Gram ran GitHub Copilot", () => {
  it.effect("is refused a session here and on a joined machine, saying how to go on", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(AgentHosts.fromHosts([]).get("copilot"));
      expect(refused.message).toBe(COPILOT_REMOVED);
      expect(refused.message).toMatch(/stays readable: move it to another agent/);
      expect(openRefusal(hello, open("copilot"))).toBe(COPILOT_REMOVED);
      expect(openRefusal(hello, open("claude"))).toBeUndefined();
    }),
  );

  it("leaves its agent and limits out of a digest a machine reads, the rest kept", () => {
    const input = {
      text: "digest",
      notice: {
        kind: "orchestration",
        budget: { limits: [limit("claude", "fiveHour"), limit("copilot", "monthly")] },
        features: [
          {
            feature: "f",
            workers: [
              { threadId: "t-1", agent: "claude" },
              { threadId: "t-2", agent: "copilot" },
            ],
          },
        ],
      },
    } as unknown as UserInput;
    expect(readableBy(hello)(input).notice).toMatchObject({
      budget: { limits: [limit("claude", "fiveHour")] },
      features: [{ workers: [{ threadId: "t-1", agent: "claude" }, { threadId: "t-2" }] }],
    });
  });
});
