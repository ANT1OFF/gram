import type { SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { harness, openSession, query, settle, take } from "./session-harness.ts";
import { fixtureMessages } from "./testing.ts";
import { makeUsageLedger } from "./usage.ts";

const ended = (modelUsage: Record<string, { contextWindow: number }>) =>
  ({ type: "result", modelUsage, usage: {}, total_cost_usd: 0 }) as unknown as SDKResultMessage;

const ledgerOn = (model: string) => {
  const ledger = makeUsageLedger();
  ledger.setSessionModel(model);
  ledger.setWireModel("m");
  return ledger;
};

const lastUsage = (compactWindow: number | undefined) =>
  Effect.gen(function* () {
    const h = harness();
    const session = yield* openSession().pipe(Effect.provide(h.layer));
    yield* take(session, 2);
    yield* session.send({ text: "work" });
    const q = query(h);
    q.compactWindow = compactWindow;
    const messages = fixtureMessages("p03-session-state-with");
    const begun = messages.findIndex((m) => m.type === "system" && m.subtype === "init") + 1;
    const push = (some: ReadonlyArray<SDKMessage>) => some.forEach((m) => q.output.push(m));
    push(messages.slice(0, begun));
    yield* settle;
    push(messages.slice(begun));
    q.output.end();
    const events = yield* Stream.runCollect(session.events);
    expect(q.options.settings).not.toHaveProperty("autoCompactWindow");
    expect(q.options.settings).not.toHaveProperty("modelSettings");
    return events.findLast((e) => e.type === "usage");
  });

describe("the window the context meter counts against", () => {
  it("is the size the session compacts at, and never above the model's own", () => {
    const ledger = ledgerOn("m");
    ledger.setCompactWindow("m", 400_000);
    expect(ledger.finish(ended({ m: { contextWindow: 1_000_000 } })).contextWindow).toBe(400_000);
    expect(ledger.finish(ended({ m: { contextWindow: 200_000 } })).contextWindow).toBe(200_000);
  });

  it("is the model's own again once the session leaves the model the size was for", () => {
    const ledger = ledgerOn("m");
    ledger.setCompactWindow("m", 400_000);
    ledger.setSessionModel("m[1m]");
    ledger.setCompactWindow("m", 400_000);
    const usage = ledger.finish(ended({ "m[1m]": { contextWindow: 1_000_000 } }));
    expect(usage.contextWindow).toBe(1_000_000);
  });

  it("comes with the point where the session compacts, only while there is one", () => {
    const ledger = ledgerOn("m");
    const usage = () => ledger.finish(ended({ m: { contextWindow: 1_000_000 } }));
    expect(usage()).not.toHaveProperty("compactsAt");
    ledger.setCompactWindow("m", 400_000, 367_000);
    expect(usage().compactsAt).toBe(367_000);
    ledger.setCompactWindow("m", 1_000_000);
    expect(usage()).not.toHaveProperty("compactsAt");
    ledger.setCompactWindow("m", 400_000, 367_000);
    ledger.setSessionModel("other");
    expect(usage()).not.toHaveProperty("compactsAt");
  });

  it.effect("comes from the CLI's context report, which Gram asks for and never sets", () =>
    Effect.gen(function* () {
      const own = yield* lastUsage(undefined);
      expect(own?.contextWindow).toBeGreaterThan(150_000);
      expect(own).not.toHaveProperty("compactsAt");
      expect(yield* lastUsage(150_000)).toMatchObject({
        contextWindow: 150_000,
        compactsAt: 117_000,
      });
    }),
  );
});
