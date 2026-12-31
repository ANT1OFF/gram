import { describe, expect, it } from "@effect/vitest";
import type { AgentHost } from "@gram/agents";
import { AgentUnavailable, HOST_PROTOCOL_VERSION } from "@gram/contracts";
import { Proc, Worktrees } from "@gram/git";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentHostOnMachine } from "../runtime/host-agent-sessions.ts";
import { attachmentsOnHost, fileReadsOn } from "./file-reads.ts";
import { filesOn } from "./files.ts";
import { followingSessions } from "./following-sessions.ts";
import { gitOn } from "./git.ts";
import { connectHost, HOST_CAPABILITIES, HOST_FEATURES, serveHost } from "./protocol.ts";
import { reposOn } from "./repos.ts";
import { sessionsOnHost } from "./sessions.ts";
import { layer, LISTED, MACHINE, REPOS, scriptedAgent, THREAD } from "./sessions.testing.ts";
import { startWaitsOf } from "./start-waits.ts";
import { terminalsOnHost } from "./terminals.ts";
import { streamPair } from "./test-stream.ts";

const WAIT = "The plan is starting.";

/** Opens a session whose agent waits for something, on a host that names `features`. */
const opening = (features: typeof HOST_FEATURES) =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<void>();
    const waiting = yield* Deferred.make<void>();
    const scripted = yield* scriptedAgent("antigravity", "host");
    const onHost: AgentHost = {
      ...scripted.host,
      open: (options) =>
        Effect.gen(function* () {
          yield* options.onStartWait?.(WAIT) ?? Effect.void;
          yield* Deferred.succeed(waiting, undefined);
          yield* Deferred.await(ready);
          return yield* scripted.host.open(options);
        }),
    };
    const { host: hostEnd, control } = yield* streamPair;
    yield* Effect.forkScoped(
      serveHost(yield* NodeSocket.fromDuplex(Effect.succeed(hostEnd)), {
        hello: {
          protocol: HOST_PROTOCOL_VERSION,
          hostId: MACHINE,
          capabilities: HOST_CAPABILITIES,
          features,
          platform: process.platform,
          pid: 1,
        },
        files: filesOn(yield* Proc),
        reads: fileReadsOn(yield* Proc),
        attachments: yield* attachmentsOnHost(mkdtempSync(join(tmpdir(), "gram-host-waits-"))),
        repos: reposOn(yield* Proc, REPOS),
        worktrees: yield* Worktrees,
        git: gitOn(yield* Proc),
        terminals: yield* terminalsOnHost,
        sessions: yield* sessionsOnHost(
          (agent) =>
            agent === "antigravity"
              ? Effect.succeed(onHost)
              : Effect.fail(new AgentUnavailable({ agent, message: "not here" })),
          () => Effect.succeed(LISTED),
        ),
        scan: Effect.succeed({ listening: new Map(), children: new Map() }),
      }),
    );
    const connection = yield* connectHost(yield* NodeSocket.fromDuplex(Effect.succeed(control)), {
      hostId: MACHINE,
    });
    const said: Array<string> = [];
    const heard = yield* Deferred.make<void>();
    const agent = agentHostOnMachine(
      followingSessions(Effect.succeed(connection)),
      connection.gone,
      (yield* scriptedAgent("antigravity", "server")).host,
      MACHINE,
      () => "http://127.0.0.1:1",
    );
    const open = yield* agent
      .open({
        threadId: THREAD,
        cwd: "/work",
        onStartWait: (message) =>
          Effect.sync(() => said.push(message)).pipe(
            Effect.andThen(Deferred.succeed(heard, undefined)),
          ),
      })
      .pipe(Effect.forkScoped);
    yield* Deferred.await(waiting);
    return { said, heard, ready, open };
  });

describe("what a session on a joined machine waits for while it opens", () => {
  it.live("is said once, before the session is open, and not after", () =>
    Effect.gen(function* () {
      const { said, heard, ready, open } = yield* opening(HOST_FEATURES);
      yield* Deferred.await(heard);
      expect(said).toEqual([WAIT]);
      yield* Effect.sleep("1200 millis");
      yield* Deferred.succeed(ready, undefined);
      yield* Fiber.join(open);
      expect(said).toEqual([WAIT]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("is not asked of a host that doesn't say, whose session opens as before", () =>
    Effect.gen(function* () {
      const { said, ready, open } = yield* opening(
        HOST_FEATURES.filter((feature) => feature !== "start-waits"),
      );
      yield* Effect.sleep("1200 millis");
      expect(said).toEqual([]);
      yield* Deferred.succeed(ready, undefined);
      yield* Fiber.join(open);
      expect(said).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("ends once the session is open, or gone", () =>
    Effect.gen(function* () {
      for (const after of [{ state: "open" }, undefined]) {
        let looks = 0;
        const waits = startWaitsOf(() => {
          looks += 1;
          return looks === 1 ? { state: "opening", waitsFor: WAIT } : after;
        });
        expect(yield* Stream.runCollect(waits)).toEqual([WAIT]);
        expect(looks).toBe(2);
      }
    }),
  );
});
