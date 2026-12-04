import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "./fake-agent.ts";
import { RuntimeTestLayer, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

// What an ACP session emits when its agent's process ends mid-turn (acp/session.ts): why, then
// `ended`, then its stream ends, with no turn end of its own.
describe("an agent process that ends mid-turn with a message queued", () => {
  it.effect("keeps the queued message, and the next send reopens the session with it first", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const fake = yield* FakeAgentControl;
      const thread = yield* runtimes.create({
        projectRoot: "/work/repo",
        checkout: { kind: "main", path: "/work/repo" },
        input: { text: "one" },
      });
      const first = yield* waitFor(
        "the first send",
        fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
      );
      yield* runtimes.send(thread.id, { text: "two" });
      yield* first.end(
        { type: "notice", level: "error", message: "The agent stopped." },
        { type: "ended", reason: "The agent stopped." },
      );
      yield* waitFor(
        "the session let go",
        runtimes.status(thread.id).pipe(Effect.map((status) => status !== "running")),
      );
      const store = yield* ThreadStore;
      expect((yield* store.listQueue(thread.id)).map((item) => item.input.text)).toEqual(["two"]);
      expect(first.sent.map((each) => each.text)).toEqual(["one"]);

      yield* runtimes.send(thread.id, { text: "three" });
      const next = yield* waitFor(
        "a new session sent the kept message",
        fake.latest(thread.id).pipe(Effect.map((s) => s !== first && s.sent.length > 0 && s)),
      );
      expect(next.sent[0]?.text).toContain("two");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
