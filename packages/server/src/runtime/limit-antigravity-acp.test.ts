import { describe, expect, it } from "@effect/vitest";
import { makeAntigravityHost } from "@gram/agents/antigravity";
import { resumeHeld } from "../app-tools/resume-held.ts";
import { LOCAL_HOST_ID, MessageId, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { AgentHosts } from "./agent-hosts.ts";
import { FakeAgentAdapter } from "./fake-agent.ts";
import { antigravityWorker, NOW, settle, waitOf, waitStatus } from "./limit-wait-fixtures.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";
import { makeRuntimeTestLayer, recordingDelivery, waitFor } from "./test-harness.ts";
import { UsageLimitReadings } from "../usage/limit-readings.ts";
import { ThreadStore } from "../persistence/thread-store.ts";

const opus = "claude-opus-5-5";
const gemini = "gemini-4-neon";
const warning =
  "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 41m58s.";
const thirdParty =
  "⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 4h29m18s.";
const origin = { threadId: "orch" as ThreadId, title: "Orchestrator", depth: 1 };
const harness = (decline = false, scope?: () => string) => {
  const prompts: Array<{ text: string; model: string; finish: (text: string) => void }> = [];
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
                text: JSON.stringify(params["prompt"]),
                model,
                finish: (text) => {
                  handlers.notification("session/update", {
                    sessionId: params["sessionId"],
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
    Effect.map(agent, (host) =>
      AgentHosts.of({
        get: () => Effect.succeed(scope ? { ...host, readAccountScope: Effect.sync(scope) } : host),
      }),
    ),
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

const automatic = (model: string) =>
  ThreadRuntimes.pipe(
    Effect.flatMap((runtimes) =>
      runtimes.create({
        projectRoot: "/work/repo",
        checkout: { kind: "main", path: "/work/repo" },
        model: { agent: "antigravity", model },
        input: { text: "automatic input", origin },
      }),
    ),
  );
const weekly = NOW + 6 * 86400000;
const rejectPool = (quota: string, login?: string) =>
  Effect.gen(function* () {
    const readings = yield* UsageLimitReadings;
    yield* readings.replaceSubscription(
      "antigravity",
      [
        {
          window: "seven_day",
          scope: "models",
          quota,
          status: "rejected",
          utilization: 1,
          resetsAt: weekly,
        },
      ],
      yield* readings.all!,
      login === undefined ? undefined : readings.scopeFor!(LOCAL_HOST_ID, login),
    );
    yield* settle;
  });
describe("Antigravity's confirmed serving model", () => {
  for (const delay of [0, 1])
    it.effect(`a rejection ${delay} ms after turn start blocks queued input`, () => {
      const h = harness();
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const runtimes = yield* ThreadRuntimes;
        const { id } = yield* antigravityWorker(gemini);
        const first = yield* h.prompt(0);
        yield* runtimes.send(id, { text: "queued", origin });
        yield* TestClock.adjust(delay);
        yield* rejectPool("gemini");
        yield* TestClock.adjust("5 seconds");
        first.finish("done");
        yield* settle;
        yield* TestClock.adjust("31 seconds");
        expect(h.prompts).toHaveLength(1);
        expect(yield* waitOf(id)).toMatchObject({
          account: expect.stringContaining("/gemini/"),
          resetsAt: weekly,
        });
        expect(yield* (yield* UsageLimitReadings).current).toMatchObject([
          { status: "rejected", at: NOW + delay },
        ]);
      }).pipe(Effect.provide(h.layer));
    });

  it.effect("polling a default Opus session retries only once when its login changes", () => {
    let login = "A";
    const h = harness(false, () => login);
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const { id } = yield* antigravityWorker("default");
      (yield* h.prompt(0)).finish(thirdParty);
      const initial = yield* waitFor("limit", waitOf(id));
      expect(initial.account).toContain("/3p/");
      yield* TestClock.adjust("1 second");
      for (const pool of ["3p", "gemini", "3p"]) {
        yield* rejectPool(pool, login);
        yield* TestClock.adjust("1 minute");
        expect(h.prompts).toHaveLength(1);
        expect((yield* waitOf(id))?.account).toBe(initial.account);
      }
      login = "B";
      yield* rejectPool("gemini", login);
      yield* TestClock.adjust("31 seconds");
      expect(h.prompts).toHaveLength(2);
      const retry = yield* h.prompt(1);
      expect(retry.model).toBe(opus);
      retry.finish(thirdParty);
      const refused = yield* waitFor("new login refusal", waitOf(id));
      expect(refused.account).not.toBe(initial.account);
      expect(refused.account).toContain("/3p/");
      expect(refused.refused).toBeDefined();
      yield* rejectPool("3p", login);
      yield* TestClock.adjust("1 minute");
      expect(h.prompts).toHaveLength(2);
    }).pipe(Effect.provide(h.layer));
  });
  for (const method of ["restart", "login"])
    it.effect(`${method} sends once and respects a second refusal`, () => {
      let scope = "A";
      const h = harness(false, () => scope);
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const { id } = yield* antigravityWorker(gemini);
        (yield* h.prompt(0)).finish(warning);
        const before = yield* waitFor("limit", waitOf(id));
        yield* TestClock.adjust("1 second");
        if (method === "login") {
          scope = "B";
          yield* runtimes.credentialsChanged(LOCAL_HOST_ID, "antigravity");
        } else
          expect((yield* resumeHeld(runtimes, yield* store.getThread(id)))?.outcome).toBe(
            "resumed",
          );
        yield* settle;
        yield* TestClock.adjust("31 seconds");
        expect(h.prompts).toHaveLength(2);
        (yield* h.prompt(1)).finish(warning);
        yield* waitFor("refused", waitOf(id));
        yield* settle;
        const after = yield* store.getThread(id);
        if (method === "login") expect(after.limitWait?.account).not.toBe(before.account);
        expect((yield* resumeHeld(runtimes, after))?.outcome).toBe("held");
        yield* TestClock.adjust("31 seconds");
        expect(h.prompts).toHaveLength(2);
      }).pipe(Effect.provide(h.layer));
    });

  it.effect("a successful retry releases queued work and a peer until another refusal", () => {
    const h = harness();
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const runtimes = yield* ThreadRuntimes;
      const { id } = yield* antigravityWorker(gemini);
      (yield* h.prompt(0)).finish(warning);
      yield* waitFor("limit", waitOf(id));
      yield* runtimes.send(id, { text: "follow up", origin });
      const peer = yield* automatic(gemini);
      yield* waitFor("peer", waitOf(peer.id));
      yield* TestClock.adjust("3 minutes");
      yield* runtimes.resumeLimitWait(id);
      (yield* h.prompt(1)).finish("ok");
      yield* settle;
      yield* TestClock.adjust("31 seconds");
      expect(h.prompts).toHaveLength(4);
      expect(h.prompts.filter((p) => p.text.includes("follow up"))).toHaveLength(1);
      expect(h.prompts.filter((p) => p.text.includes("automatic input"))).toHaveLength(1);
      (yield* h.prompt(2)).finish("ok");
      (yield* h.prompt(3)).finish(warning);
      yield* settle;
      const later = yield* automatic(gemini);
      yield* settle;
      expect((yield* waitOf(later.id))?.account).toContain("/gemini/");
      expect(h.prompts).toHaveLength(4);
    }).pipe(Effect.provide(h.layer));
  });

  it.effect(
    "a direct default prompt can release a confirmed Opus peer without releasing Gemini",
    () => {
      const h = harness();
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const blocked = yield* antigravityWorker(gemini);
        (yield* h.prompt(0)).finish(warning);
        yield* waitFor("Gemini", waitOf(blocked.id));
        const peer = yield* antigravityWorker("default");
        (yield* h.prompt(1)).finish(thirdParty);
        yield* waitFor("Opus", waitOf(peer.id));
        yield* TestClock.adjust("1 minute");
        yield* antigravityWorker("default");
        (yield* h.prompt(2)).finish("done");
        yield* settle;
        yield* TestClock.adjust("31 seconds");
        expect(h.prompts).toHaveLength(4);
        expect(h.prompts[3]?.model).toBe(opus);
        expect(yield* waitOf(peer.id)).toBeUndefined();
        expect((yield* waitOf(blocked.id))?.account).toContain("/gemini/");
      }).pipe(Effect.provide(h.layer));
    },
  );

  it.effect("checks a default launch after identity and delivers once after reset", () => {
    const h = harness();
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const { id } = yield* antigravityWorker(opus);
      (yield* h.prompt(0)).finish(thirdParty);
      yield* waitFor("limit", waitOf(id));
      yield* TestClock.adjust("1 second");
      const peer = yield* automatic("default");
      yield* settle;
      expect(h.prompts).toHaveLength(1);
      expect((yield* waitOf(peer.id))?.account).toContain("/3p/");
      yield* TestClock.adjust("5 hours");
      yield* settle;
      expect(h.prompts).toHaveLength(3);
      expect(h.prompts.filter((p) => p.text.includes("automatic input"))).toHaveLength(1);
    }).pipe(Effect.provide(h.layer));
  });

  it.effect("holds a pending wake through a mid-turn switch until reset", () => {
    const h = harness();
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const runtimes = yield* ThreadRuntimes;
      const blocked = yield* antigravityWorker(gemini);
      (yield* h.prompt(0)).finish(warning);
      yield* waitFor("limit", waitOf(blocked.id));
      const { id } = yield* antigravityWorker(opus);
      const first = yield* h.prompt(1);
      yield* runtimes.setModel(id, { agent: "antigravity", model: gemini });
      const wake = recordingDelivery({ text: "wake up" });
      yield* runtimes.requestSystemDelivery(id, "wake", wake.delivery);
      first.finish("done");
      yield* TestClock.adjust("31 seconds");
      expect(wake.calls).toEqual([]);
      expect((yield* waitOf(id))?.account).toContain("/gemini/");
      yield* TestClock.adjust("1 hour");
      yield* settle;
      expect(wake.calls).toEqual(["build", "accepted"]);
      expect(h.prompts.filter((p) => p.text.includes("wake up"))).toHaveLength(1);
    }).pipe(Effect.provide(h.layer));
  });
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
