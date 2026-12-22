import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { AgentHosts } from "./agent-hosts.ts";
import { FakeAgentAdapter, FakeAgentControl } from "./fake-agent.ts";
import { makeRuntimeTestLayer, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

/** An agent whose sends never return, as while a machine that stopped is waited for. */
const sendsNeverReturn = Layer.effectContext(
  Effect.gen(function* () {
    const hosts = yield* AgentHosts;
    const control = yield* FakeAgentControl;
    return Context.make(
      AgentHosts,
      AgentHosts.of({
        get: (kind) =>
          hosts.get(kind).pipe(
            Effect.map((host) => ({
              ...host,
              open: (options: Parameters<typeof host.open>[0]) =>
                host.open(options).pipe(
                  Effect.map((session) => ({
                    ...session,
                    send: (...args: Parameters<typeof session.send>) =>
                      Effect.andThen(session.send(...args), Effect.never),
                  })),
                ),
            })),
          ),
      }),
    ).pipe(Context.add(FakeAgentControl, control));
  }),
).pipe(Layer.provide(FakeAgentAdapter));

it.effect(
  "a thread whose send waits for its machine doesn't keep the snapshot from being read",
  () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const fake = yield* FakeAgentControl;
      const thread = yield* runtimes.create({
        projectRoot: "/work/repo",
        checkout: { kind: "main", path: "/work/repo" },
        input: { text: "one" },
      });
      yield* waitFor(
        "the send that never returns",
        fake.latest(thread.id).pipe(Effect.map((session) => session.sent.length === 1)),
      );
      const reading = yield* Effect.forkScoped(runtimes.snapshot);
      yield* TestClock.adjust("1 second");
      const read = reading.pollUnsafe();
      expect(read?._tag).toBe("Success");
      const [summary] = yield* Fiber.join(reading);
      expect(summary?.thread.id).toBe(thread.id);
      expect(summary?.status).toBe("running");
    }).pipe(
      Effect.provide(makeRuntimeTestLayer(undefined, undefined, undefined, sendsNeverReturn)),
    ),
);
