// A person who writes to a thread through the platform in front wants its folder looked for again,
// as one who writes in Gram's own app does.
import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { hasGit, makeRepo, run } from "../git/test-repo.ts";
import { memoryMachineStore } from "../host/paired-machines.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { MACHINE } from "../host/stop-resume-test-fixtures.ts";
import { GIT_HEAVY, makeWorld, waitSent, withServer } from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { EmbedInbound, type EmbedHandler } from "./inbound.ts";
import { ThreadMessagesInboundLive } from "./thread-messages.ts";
import { ThreadStartsInboundLive } from "./thread-starts.ts";

const person = { id: "user-7", name: "Ada" };
const looked = { url: "https://github.com/acme/api" };

describe.skipIf(!hasGit)("a person's message from the platform", GIT_HEAVY, () => {
  it.effect("has its thread's folder looked for again, however it is delivered", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const clones = join(world.dir, "clones");
          mkdirSync(clones, { recursive: true });
          renameSync(makeRepo(join(world.dir, "made-api")), join(clones, "api"));
          run(join(clones, "api"), "remote", "add", "origin", looked.url);
          const store = yield* ThreadStore;
          yield* store.updateSettings(
            (settings) => ({ ...settings, agents: { ...settings.agents, cloneFolder: clones } }),
            [["agents", "cloneFolder"]],
          );
          const hosts = yield* RemoteHosts.make(memoryMachineStore());
          const handlers = new Map<string, EmbedHandler>();
          yield* Layer.build(
            Layer.mergeAll(ThreadStartsInboundLive, ThreadMessagesInboundLive).pipe(
              Layer.provide(
                Layer.succeed(EmbedInbound, {
                  route: (_method, name, handler) =>
                    Effect.sync(() => void handlers.set(name, handler)),
                  respond: () => Effect.succeed(undefined),
                }),
              ),
              Layer.provide(Layer.succeed(RemoteHosts)(hosts)),
            ),
          );
          const made = yield* handlers.get("thread-starts")!({
            person,
            key: "p-1",
            repositories: ["acme/api"],
            text: "Plan the new endpoint.",
            typed: true,
          });
          const { threadId } = made.body as { readonly threadId: ThreadId };
          yield* waitSent(threadId, 1);
          const known = () => hosts.stops.knownNothing(MACHINE, threadId, "/lost", looked);
          for (const mode of ["queue", "steer", "interrupt"]) {
            hosts.stops.foundNothing(MACHINE, threadId, "/lost", looked, 0);
            expect(known()).toBe(true);
            const sent = yield* handlers.get("thread-messages")!({
              person,
              threadId,
              key: `k-${mode}`,
              text: "Where is it?",
              mode,
            });
            expect(sent.status).toBe(200);
            expect(known()).toBe(false);
          }
        }),
      );
    }),
  );
});
