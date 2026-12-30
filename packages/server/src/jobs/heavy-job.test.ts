import { describe, expect, it } from "@effect/vitest";
import { LOCAL_HOST_ID } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hasGit } from "../git/test-repo.ts";
import { ServerWork } from "../host/ownership.ts";
import { RemoteHosts, type RemoteHostsShape } from "../host/remote-hosts.ts";
import { makeStopMarks } from "../host/stop-marks.ts";
import {
  atAutonomy,
  makeWorld,
  openOrchestrator,
  serverLayer,
  spawn,
  waitReal,
} from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";

/** This computer, listed as an orchestrator's hosted machine, so jobs run here and take turns. */
const hostedHere = Layer.succeed(RemoteHosts, {
  machines: { list: () => [], known: () => [], get: () => undefined },
  stops: makeStopMarks(),
  watch: () => () => undefined,
  list: () => [
    {
      id: LOCAL_HOST_ID,
      name: "grace-machine",
      confirmed: true,
      owner: "grace",
      onDemand: "personal",
      onlineSince: 1,
    },
  ],
} as unknown as RemoteHostsShape);

describe.skipIf(!hasGit || process.platform === "win32")("a heavy job's turn", () => {
  it.effect("lasts as long as its command, and is given back when one can't start", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const context = yield* Layer.build(serverLayer(world).pipe(Layer.provide(hostedHere)));
      yield* Effect.gen(function* () {
        const { thread } = yield* openOrchestrator(world);
        const session = yield* atAutonomy(thread, "full", { maxConcurrentWorkers: 8 });
        const first = yield* spawn(session, { feature: "first" });
        const second = yield* spawn(session, { feature: "second" });
        const store = yield* ThreadStore;
        const runtimes = yield* ThreadRuntimes;
        for (const { thread: worker } of [first, second])
          yield* runtimes.updateThread(worker.id, (row) => ({
            ...row,
            mode: "bypassPermissions" as const,
          }));
        const jobs = (worker: typeof first) =>
          store.getThread(worker.thread.id).pipe(Effect.map((row) => row.jobs ?? []));
        const go = join(world.repo, "go");
        const heavy = (worker: typeof first, command: string, logPath?: string) =>
          worker.session.callTool("start_job", {
            command,
            label: "check",
            heavy: true,
            ...(logPath === undefined ? {} : { logPath }),
          });

        // A launch that fails keeps no turn from the next worker.
        const taken = (yield* store.getThread(first.thread.id)).checkout.path;
        writeFileSync(join(taken, "taken.log"), "keep");
        const failed = yield* heavy(first, "true", "taken.log").pipe(Effect.flip);
        expect(failed.message).toContain("Could not launch");

        yield* heavy(second, `until test -e "${go}"; do sleep 0.05; done`);
        const queued = yield* heavy(first, "echo ran > ran.txt");
        expect(queued).toMatchObject({ state: "queued", position: 1 });
        expect(yield* jobs(first)).toEqual([]);

        writeFileSync(go, "");
        yield* waitReal(
          "the running job's end",
          jobs(second).pipe(Effect.map((all) => all[0]?.state === "exited")),
        );
        const started = yield* waitReal(
          "the turn to pass on",
          heavy(first, "echo ran > ran.txt").pipe(
            Effect.map((answer) => "id" in (answer as object) && answer),
          ),
        );
        expect(started).toHaveProperty("id");
        yield* waitReal(
          "the next job's output",
          Effect.sync(() => existsSync(join(taken, "ran.txt"))),
        );
      }).pipe(Effect.provide(context), Effect.provideService(ServerWork, true));
    }).pipe(Effect.scoped),
  );
});
