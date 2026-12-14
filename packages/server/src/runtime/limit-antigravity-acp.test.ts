import { describe, expect, it } from "@effect/vitest";
import { makeAntigravityHost } from "@gram/agents/antigravity";
import { MessageId, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { AgentHosts } from "./agent-hosts.ts";
import { FakeAgentAdapter } from "./fake-agent.ts";
import { antigravityWorker, NOW, settle, waitOf, waitStatus } from "./limit-wait-fixtures.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";
import { makeRuntimeTestLayer, waitFor } from "./test-harness.ts";
import { UsageLimitReadings } from "../usage/limit-readings.ts";
import { ThreadStore } from "../persistence/thread-store.ts";

const opus = "claude-opus-5-5";
const gemini = "gemini-4-neon";
const warning =
  "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 41m58s.";
const thirdParty =
  "⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 4h29m18s.";
const origin = { threadId: "orch" as ThreadId, title: "Orchestrator", depth: 1 };
const harness = (decline = false) => {
  const prompts: Array<{ model: string; finish: (text: string) => void }> = [];
  let seq = 0;
  const agent = makeAntigravityHost({
    binary: Effect.succeed("agy"),
    env: Effect.succeed({}),
    newMessageId: () => MessageId.make("message-" + ++seq),
    start: ({ handlers }) => {
      let model = opus;
      const sessionId = "session-" + ++seq;
      return {
        request: async (method, params) => {
          if (method === "initialize")
            return { agentCapabilities: { sessionCapabilities: { resume: {} } } };
          if (method === "session/new" || method === "session/resume")
            return {
              sessionId,
              configOptions: [
                {
                  id: "model",
                  currentValue: model,
                  options: [opus, gemini].map((value) => ({ value, name: value })),
                },
              ],
            };
          if (method === "session/set_config_option" && params["configId"] === "model") {
            if (decline) throw new Error("model unavailable");
            model = String(params["value"]);
          }
          if (method === "session/prompt")
            return new Promise((resolve) =>
              prompts.push({
                model,
                finish: (text) => {
                  handlers.notification("session/update", {
                    sessionId,
                    update: {
                      sessionUpdate: "agent_message_chunk",
                      content: { type: "text", text },
                    },
                  });
                  resolve({ stopReason: "end_turn" });
                },
              }),
            );
          return {};
        },
        notify: () => {},
        pid: 1,
        ended: new Promise<string>(() => {}),
        stop: async () => {},
      };
    },
  });
  const hosts = Layer.effect(
    AgentHosts,
    Effect.map(agent, (host) => AgentHosts.of({ get: () => Effect.succeed(host) })),
  );
  return {
    layer: makeRuntimeTestLayer(
      undefined,
      undefined,
      undefined,
      Layer.merge(FakeAgentAdapter, hosts),
    ),
    prompt: (index: number) =>
      waitFor(
        "ACP prompt " + index,
        Effect.sync(() => prompts[index]),
      ),
    prompts,
  };
};

describe("Antigravity's confirmed serving model", () => {
  it.effect("keeps the active default model and its hold after a rejected selection", () => {
    const h = harness(true);
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const runtimes = yield* ThreadRuntimes;
      const { id } = yield* antigravityWorker("default");
      const first = yield* h.prompt(0);
      expect(first.model).toBe(opus);
      first.finish(warning);
      yield* waitFor("limit", waitOf(id));
      expect((yield* waitOf(id))?.account).toContain("/3p/");
      const before = yield* waitOf(id);
      expect(
        (yield* runtimes.setModel(id, { agent: "antigravity", model: gemini }).pipe(Effect.result))
          ._tag,
      ).toBe("Failure");
      yield* TestClock.adjust("31 seconds");
      expect(yield* waitOf(id)).toEqual(before);
      expect((yield* (yield* ThreadStore).getThread(id)).model.model).toBe("default");
      expect(h.prompts).toHaveLength(1);
    }).pipe(Effect.provide(h.layer));
  });
  for (const result of ["success", "refusal"])
    it.effect(`attributes mid-prompt ${result} to the serving model`, () => {
      const h = harness();
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const readings = yield* UsageLimitReadings;
        yield* readings.replaceSubscription(
          "antigravity",
          [
            {
              window: "seven_day",
              scope: "models",
              quota: "gemini",
              status: "rejected",
              utilization: 1,
              resetsAt: NOW + 86400000,
            },
          ],
          [],
        );
        yield* TestClock.adjust("1 second");
        const runtimes = yield* ThreadRuntimes;
        const { id } = yield* antigravityWorker(opus);
        const first = yield* h.prompt(0);
        yield* runtimes.setModel(id, { agent: "antigravity", model: gemini });
        if (result === "success") yield* runtimes.send(id, { text: "queued", origin });
        first.finish(result === "success" ? "done" : warning);
        yield* waitStatus(id, "idle");
        yield* settle;
        expect((yield* readings.all!).find((r) => r.quota === "gemini")?.status).toBe("rejected");
        if (result === "refusal") {
          const peer = yield* runtimes.create({
            projectRoot: "/work/repo",
            checkout: { kind: "main", path: "/work/repo" },
            model: { agent: "antigravity", model: opus },
            input: { text: "peer", origin },
          });
          yield* settle;
          expect((yield* waitOf(peer.id))?.account).toContain("/3p/");
        }
        if (result === "success") expect((yield* waitOf(id))?.account).toContain("/gemini/");
        yield* runtimes.send(id, { text: "follow up", origin });
        yield* settle;
        expect(yield* waitOf(id)).toMatchObject({
          account: expect.stringContaining("/gemini/"),
          resetsAt: NOW + 86400000,
        });
      }).pipe(Effect.provide(h.layer));
    });
  for (const fresh of ["startFreshOn", "freshSession"] as const)
    it.effect(`${fresh} reconciles the new pool before sending queued work`, () => {
      const h = harness();
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const runtimes = yield* ThreadRuntimes;
        const { id } = yield* antigravityWorker(fresh === "freshSession" ? gemini : opus);
        (yield* h.prompt(0)).finish(fresh === "freshSession" ? warning : thirdParty);
        yield* waitFor("limit", waitOf(id));
        yield* runtimes.send(id, { text: "follow up", origin });
        const model = fresh === "freshSession" ? opus : gemini;
        yield* runtimes[fresh](id, { agent: "antigravity", model });
        yield* settle;
        yield* TestClock.adjust("31 seconds");
        const resumed = yield* h.prompt(1);
        expect(resumed.model).toBe(model);
        resumed.finish("resumed");
        const queued = yield* h.prompt(2);
        expect(queued.model).toBe(model);
        queued.finish("done");
        yield* waitStatus(id, "idle");
        expect(yield* waitOf(id)).toBeUndefined();
        expect(h.prompts).toHaveLength(3);
      }).pipe(Effect.provide(h.layer));
    });
});
