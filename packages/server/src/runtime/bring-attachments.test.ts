import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { join } from "node:path";
import { ObjectStore } from "../embedding/object-store.ts";
import { FakeAgentControl } from "./fake-agent.ts";
import { RuntimeTestLayer, TEST_CONFIG, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

it.effect("brings a message's attachments back before its agent is given it", () => {
  const steps: Array<string> = [];
  const objects = Layer.effect(
    ObjectStore,
    Effect.map(ObjectStore, (off) => ({
      ...off,
      fetch: (key: string) => Effect.sync(() => steps.push(`fetch ${key}`) > 0),
    })),
  );
  return Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const fake = yield* FakeAgentControl;
    const { id } = yield* runtimes.create({
      projectRoot: "/work/home",
      checkout: { kind: "main", path: "/work/home" },
    });
    const at = join(TEST_CONFIG.dataDir, "attachments", id, "a.txt");
    const elsewhere = { path: "/work/home/b.txt" };
    yield* runtimes.send(id, { text: "Read it", attachments: [{ path: at }, elsewhere] });
    const session = yield* fake.latest(id);
    yield* waitFor(
      "the message",
      Effect.sync(() => session.sent.length === 1),
    );
    expect(steps).toEqual([`fetch attachments/${id}/a.txt`]);
    expect(session.sent[0]?.attachments).toHaveLength(2);
  }).pipe(Effect.provide(RuntimeTestLayer.pipe(Layer.provide(objects))));
});
