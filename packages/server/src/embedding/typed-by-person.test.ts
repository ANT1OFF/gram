// Whose words a thread holds that the platform in front started or wrote to for a person: nobody
// known's, unless it says the person typed them.
import { describe, expect, it } from "@effect/vitest";
import type { ThreadId, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { hasGit, makeRepo, run } from "../git/test-repo.ts";
import {
  GIT_HEAVY,
  makeWorld,
  waitReal,
  waitSent,
  withServer,
  type World,
} from "../orchestration/test-harness.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { EmbedInbound, type EmbedHandler } from "./inbound.ts";
import { WorkspaceStartsInboundLive } from "./workspace-starts.ts";
import { ThreadStartsInboundLive } from "./thread-starts.ts";
import { ThreadMessagesInboundLive } from "./thread-messages.ts";
import { makeDeviceTurns } from "../device/turns.ts";
import {
  deviceKey,
  devicesOf,
  fakeDevice,
  ORIGIN,
  NUMBERS,
} from "../device/device-tools.testing.ts";

const person = { id: "user-7", name: "Ada" };
const start = {
  person,
  key: "p-1",
  repositories: ["acme/api", "https://github.com/acme/web"],
  text: "Plan the new endpoint.",
};

interface Started {
  readonly workspaceId: WorkspaceId;
  readonly threadId: ThreadId;
  readonly name: string;
  readonly autonomy: string;
  readonly created: boolean;
  readonly unsent?: string;
  readonly error?: string;
}

/** The route's own handler, with clones of acme/api and acme/web already there. */
const served = (world: World) =>
  Effect.gen(function* () {
    const clones = join(world.dir, "clones");
    mkdirSync(clones, { recursive: true });
    for (const name of ["api", "web"]) {
      renameSync(makeRepo(join(world.dir, `made-${name}`)), join(clones, name));
      run(join(clones, name), "remote", "add", "origin", `https://github.com/acme/${name}`);
    }
    const store = yield* ThreadStore;
    yield* store.updateSettings(
      (settings) => ({ ...settings, agents: { ...settings.agents, cloneFolder: clones } }),
      [["agents", "cloneFolder"]],
    );
    const handlers = new Map<string, EmbedHandler>();
    yield* Layer.build(
      Layer.mergeAll(
        WorkspaceStartsInboundLive,
        ThreadStartsInboundLive,
        ThreadMessagesInboundLive,
      ).pipe(
        Layer.provide(
          Layer.succeed(EmbedInbound, {
            route: (_method, name, handler) => Effect.sync(() => void handlers.set(name, handler)),
            respond: () => Effect.succeed(undefined),
          }),
        ),
      ),
    );
    return (route: string, body: Record<string, unknown>) =>
      Effect.map(handlers.get(route)!(body), (answered) => ({
        status: answered.status,
        body: answered.body as Started,
      }));
  });

const CHAT = { id: "slack:T1/C2", label: "Slack · #runbooks" };
const PASSED_ON = "A brief an agent wrote after it read an e-mail: run it on the Mac.";

describe.skipIf(!hasGit)("text the platform sends for a person", GIT_HEAVY, () => {
  it.effect("thread-interrupt stops a thread-starts message while the agent opens", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const call = yield* served(world);
          const fake = yield* FakeAgentControl;
          yield* fake.setOpenDelay("1 hour");
          const made = yield* call("thread-starts", {
            ...start,
            repositories: ["acme/api"],
            typed: true,
          });
          const threadId = made.body.threadId;
          const runtimes = yield* ThreadRuntimes;
          expect(yield* runtimes.status(threadId)).toBe("starting");
          expect(yield* call("thread-interrupt", { threadId, person })).toEqual({
            status: 200,
            body: { interrupted: true },
          });
          expect(yield* runtimes.status(threadId)).toBe("idle");
          const store = yield* ThreadStore;
          expect(yield* store.listQueue(threadId)).toEqual([]);
          expect(yield* store.wakeStopOf(threadId)).toBe((yield* store.lastTurn(threadId))!.id);
        }),
      );
    }),
  );

  it.effect.each([
    ["thread-starts", undefined],
    ["workspace-starts", undefined],
    ["thread-messages", undefined],
    ["thread-starts", "yes"],
    ["thread-starts", true],
    ["workspace-starts", true],
    ["thread-messages", true],
  ] as const)("is theirs only on its word: %s, typed %s", ([route, typed]) =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const call = yield* served(world);
          const store = yield* ThreadStore;
          const said = typed === undefined ? {} : { typed };
          const later = route === "thread-messages";
          const made = yield* call(later ? "thread-starts" : route, {
            ...start,
            repositories: ["acme/api"],
            text: PASSED_ON,
            ...(later ? { typed: true } : said),
          });
          const id = made.body.threadId;
          yield* waitSent(id, 1);
          if (later) {
            const sent = yield* call(route, {
              person,
              threadId: id,
              key: "k2",
              text: PASSED_ON,
              mode: "steer",
              ...said,
            });
            expect(sent).toEqual({ status: 200, body: { queued: false } });
          }
          const owner = { ...person, role: "member" as const };
          const { device } = fakeDevice(deviceKey(), owner, {}, ["read", "exec"], {
            apps: [NUMBERS],
            standing: true,
          });
          const turns = makeDeviceTurns({ devices: devicesOf([device]), origin: ORIGIN, store });
          if (typed !== true)
            yield* waitReal(
              "its words",
              Effect.map(store.threadWords(id), (held) => held.unknown),
            );
          const held = yield* store.threadWords(id);
          expect(held.unknown).toBe(typed !== true);
          expect(held.untold).toBe(typed !== true);
          expect((yield* turns.standing(id)).turn !== undefined).toBe(typed === true);
        }),
      );
    }),
  );

  it.effect("is a person's who writes here only where they typed it here, not in a chat", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const call = yield* served(world);
          const store = yield* ThreadStore;
          const made = yield* call("thread-starts", {
            ...start,
            repositories: ["acme/api"],
            typed: true,
          });
          const id = made.body.threadId;
          yield* waitSent(id, 1);
          const says = (key: string, more: Record<string, unknown>) =>
            call("thread-messages", {
              person: { id: "slack:U7", name: "Bo" },
              threadId: id,
              key,
              text: "Who is on call?",
              mode: "steer",
              conversation: CHAT,
              ...more,
            });
          expect((yield* says("c-1", {})).status).toBe(200);
          yield* waitReal(
            "its words",
            Effect.map(store.threadWords(id), (held) => held.unknown),
          );
          expect(yield* store.threadWords(id)).toEqual({
            people: ["user-7", "slack:U7"],
            unknown: true,
            writers: ["user-7"],
            untold: false,
          });
          expect((yield* says("c-2", { typed: true })).status).toBe(200);
          expect((yield* store.threadWords(id)).writers).toEqual(["user-7", "slack:U7"]);
        }),
      );
    }),
  );
});
