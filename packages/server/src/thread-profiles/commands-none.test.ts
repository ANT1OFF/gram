// A thread whose profile says it runs no commands, over the runtime and the fake agent.
import { describe, expect, it } from "@effect/vitest";
import {
  AppToolError,
  COMMANDS_NEEDED,
  type ModelRef,
  type ThreadProfileBinding,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { defineAppTool } from "../app-tools/definition.ts";
import { HELD_APP_TOOLS } from "../app-tools/held-tools.ts";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { RuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";

const HELD: ThreadProfileBinding = { charter: "Help.", commands: "none" };

const started = (profile: ThreadProfileBinding, model?: ModelRef) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const fake = yield* FakeAgentControl;
    const thread = yield* runtimes.create({
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo" },
      profile,
      ...(model === undefined ? {} : { model }),
      input: { text: "one" },
    });
    const session = yield* waitFor(
      "the first send",
      fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
    );
    return { runtimes, fake, thread, session };
  });

const outside = defineAppTool({
  descriptor: { name: "start_job", class: "self", description: "Runs a program." },
  input: Schema.Struct({}),
  handle: () => Effect.succeed({ ran: true }),
});

describe("a thread that runs no commands", () => {
  it.effect("opens a session that runs none, again each time it opens one", () =>
    Effect.gen(function* () {
      const { runtimes, fake, thread, session } = yield* started(HELD);
      expect(session.options.commands).toBe("none");
      expect(session.options.additionalDirectories).toBeUndefined();
      yield* session.completeTurn();
      yield* waitFor("idle", runtimes.status(thread.id).pipe(Effect.map((s) => s === "idle")));
      yield* runtimes.startFreshOn(thread.id, { ...thread.model, model: "fake-haiku" });
      yield* runtimes.send(thread.id, { text: "two" });
      const next = yield* waitFor(
        "the next session",
        fake.latest(thread.id).pipe(Effect.map((s) => s !== session && s.sent.length === 1 && s)),
      );
      expect(next.options.commands).toBe("none");
      const plain = yield* started({ charter: "Help." });
      expect(plain.session.options).not.toHaveProperty("commands");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("is given a few of Gram's own tools, listed and called", () =>
    Effect.gen(function* () {
      const registry = yield* AppToolRegistry;
      yield* registry.register([outside]);
      const held = yield* started(HELD);
      const plain = yield* started({ charter: "Help." });
      const names = (thread: typeof held.thread) =>
        registry
          .boundFor(thread.id)
          .pipe(
            Effect.map((bound) =>
              bound.forTransport(thread.id, "plain").map((tool) => tool.descriptor.name),
            ),
          );
      const listed = yield* names(held.thread);
      expect(listed.filter((name) => !HELD_APP_TOOLS.has(name))).toEqual([]);
      expect(yield* names(plain.thread)).toContain("start_job");
      expect(yield* plain.session.callTool("start_job", {})).toEqual({ ran: true });
      expect(yield* Effect.flip(held.session.callTool("start_job", {}))).toBeInstanceOf(
        AppToolError,
      );
      // One whose thread can't be read is held too.
      expect(yield* registry.boundFor("gone" as typeof held.thread.id)).toBeDefined();
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("never goes to an agent that can't be held to it", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const { runtimes, fake, thread, session } = yield* started(HELD);
      yield* session.completeTurn();
      yield* waitFor("idle", runtimes.status(thread.id).pipe(Effect.map((s) => s === "idle")));
      const refused = yield* Effect.flip(
        runtimes.startFreshOn(thread.id, { agent: "codex", model: "fake-opus" }),
      );
      expect(refused).toMatchObject({ _tag: "InvalidState", message: COMMANDS_NEEDED });
      expect((yield* store.getThread(thread.id)).model).toEqual(thread.model);
      expect(yield* fake.latest(thread.id)).toBe(session);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("keeps it in the store, where every later session reads it", () =>
    Effect.gen(function* () {
      const { thread } = yield* started(HELD);
      const store = yield* ThreadStore;
      expect((yield* store.getThread(thread.id)).profile?.commands).toBe("none");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
