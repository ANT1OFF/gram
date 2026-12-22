// A headless Gram that stops in order leaves the agents on its machines working, and the next one
// over the same data takes them up (`makeMachineKeptSessions`): two whole servers in a row, and one
// machine whose host outlives the first.

import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { RemoteAppTools } from "@gram/agents";
import { afterAll, describe, expect, it } from "@effect/vitest";
import { type HostId, MessageId, type Thread } from "@gram/contracts";
import { ProcLive, WorktreesLive } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { eventually, hasGit } from "../git/test-repo.ts";
import { FakeAgentControl, makeFakeAgentAdapter } from "../runtime/fake-agent.ts";
import { replyStart } from "../runtime/test-harness.ts";
import {
  dir,
  makeProject,
  machineService,
  listMachines,
  joinedMachine,
  dialIn,
  runningGram,
  removeDir,
} from "./test/headless-fixtures.ts";

afterAll(removeDir);

describe.skipIf(!hasGit)("a headless Gram replaced by another over the same data", () => {
  const REPLY = MessageId.make("reply-across");
  const text = (delta: string) =>
    ({
      type: "chunk",
      messageId: REPLY,
      chunk: { type: "text-delta", id: "t1", delta },
    }) as const;

  /** A Gram that stops while an orchestrator on the machine is half way through its reply. */
  const stoppedMidTurn = (name: string, portNow: { port: number }) =>
    Effect.gen(function* () {
      const project = makeProject(name);
      const dataDir = join(dir, `${name}-data`);
      const machineAgents = yield* Layer.build(makeFakeAgentAdapter());
      const fake = yield* FakeAgentControl.pipe(Effect.provideContext(machineAgents));
      const tools: Array<RemoteAppTools> = [];
      const diskId = randomUUID();
      const build = (hostId: HostId) =>
        machineService(hostId, () => portNow.port, project.env, tools, name, diskId).pipe(
          Effect.provideContext(machineAgents),
          Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive))),
        );
      const lasting = yield* Effect.scope;
      const left = yield* Effect.gen(function* () {
        const gram = yield* runningGram(dataDir);
        portNow.port = gram.port;
        const identity = yield* joinedMachine(gram.port, gram.local);
        const machine = yield* build(identity.hostId).pipe(Scope.provide(lasting));
        yield* gram.app["settings.set"]({
          patch: { agents: { recommendedSetup: { enabled: false } } },
        });
        const added = yield* gram.app["projects.add"]({ root: project.root });
        yield* dialIn(gram.port, identity, machine.service);
        yield* eventually(
          "the machine online",
          Effect.map(listMachines(gram.port, gram.local), (machines) =>
            machines.find((each) => each.onlineSince !== undefined && each.models !== undefined),
          ),
        );
        const thread: Thread = yield* gram.app["workspace.startTask"]({
          target: { projectId: added.id },
          input: { text: "Plan the work." },
        });
        const session = yield* eventually(
          "the session's first message",
          Effect.sync(() =>
            fake.sessions.find((s) => s.options.threadId === thread.id && s.sent.length > 0),
          ),
        );
        yield* session.emit(
          { type: "status", status: "running" },
          { type: "chunk", messageId: REPLY, chunk: replyStart(REPLY) },
          { type: "chunk", messageId: REPLY, chunk: { type: "text-start", id: "t1" } },
          text("first half"),
        );
        yield* eventually(
          "the half reply stored",
          Effect.gen(function* () {
            const runtimes = yield* ThreadRuntimes;
            return (yield* runtimes.status(thread.id)) === "running";
          }).pipe(Effect.provideContext(gram.context)),
        );
        return { identity, machine, thread, session };
      }).pipe(Effect.scoped);
      return { ...left, dataDir, fake, tools, build };
    });

  it.live(
    "leaves the machine's agent working, and the next one takes the turn up whole",
    () =>
      Effect.gen(function* () {
        const portNow = { port: 0 };
        const { identity, machine, thread, session, dataDir, fake, tools } = yield* stoppedMidTurn(
          "swapped",
          portNow,
        );
        expect(session.closed).toBe(false);
        // With no Gram at all, the agent goes on.
        yield* session.emit(text(", second half"));

        const gram = yield* runningGram(dataDir);
        portNow.port = gram.port;
        yield* dialIn(gram.port, identity, machine.service);
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          // Its app tools were pointed at the Gram that runs now, and answer.
          const pointed = yield* eventually(
            "the app tools pointed at the new Gram",
            Effect.sync(() => (tools.length > 1 ? tools.at(-1) : undefined)),
          );
          const listed = yield* Effect.promise(() => pointed.call("list_workers", {}));
          expect(listed.isError, JSON.stringify(listed.content)).not.toBe(true);
          yield* session.emit(
            { type: "chunk", messageId: REPLY, chunk: { type: "text-end", id: "t1" } },
            { type: "chunk", messageId: REPLY, chunk: { type: "finish" } },
            { type: "turnEnd", reason: "completed" },
            { type: "status", status: "idle" },
          );
          const ended = yield* eventually(
            "the turn's end",
            Effect.map(store.lastTurn(thread.id), (turn) =>
              turn?.endedAt === undefined ? undefined : turn,
            ),
          );
          expect(ended.reason).toBe("completed");
          // The reply holds what streamed before the first Gram stopped and while none ran.
          const reply = (yield* store.listMessages(thread.id)).find((m) => m.id === REPLY);
          expect(reply?.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("")).toBe(
            "first half, second half",
          );
          expect((yield* store.getThread(thread.id)).lastError).toBeUndefined();
        }).pipe(Effect.provideContext(gram.context));
        // One agent session from start to end, sent its message once.
        expect(fake.sessions).toEqual([session]);
        expect(session.sent).toHaveLength(1);
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "ends the turn, and says the machine was lost, when it never dials in again",
    () =>
      Effect.gen(function* () {
        const { thread, dataDir, fake } = yield* stoppedMidTurn("never-back", { port: 0 });
        // Stopped again while it waits: the next one ends the turn all the same.
        yield* runningGram(dataDir, 2_000).pipe(Effect.scoped);
        const gram = yield* runningGram(dataDir, 2_000);
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          const ended = yield* eventually(
            "the turn's end",
            Effect.map(store.lastTurn(thread.id), (turn) =>
              turn?.endedAt === undefined ? undefined : turn,
            ),
          );
          expect(ended.reason).toBe("error");
          const lost = yield* eventually(
            "why it ended",
            Effect.map(store.getThread(thread.id), (now) => now.lastError),
          );
          expect(lost.machineLost).toMatchObject({ machine: "lasting box" });
        }).pipe(Effect.provideContext(gram.context));
        expect(fake.sessions).toHaveLength(1);
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "carries the turn on in a resumed session when the machine's host restarted meanwhile",
    () =>
      Effect.gen(function* () {
        const portNow = { port: 0 };
        const { identity, thread, session, dataDir, fake, build } = yield* stoppedMidTurn(
          "host-restarted",
          portNow,
        );
        const gram = yield* runningGram(dataDir);
        portNow.port = gram.port;
        const restarted = yield* build(identity.hostId);
        yield* dialIn(gram.port, identity, restarted.service);
        const resumed = yield* eventually(
          "the resumed session",
          Effect.sync(() => fake.sessions.find((s) => s !== session && s.sent.length > 0)),
        );
        expect(resumed.options.threadId).toBe(thread.id);
        expect(resumed.options.resumeId).toBeDefined();
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "after a crash, continues the cut turn once its old session on the machine has ended",
    () =>
      Effect.gen(function* () {
        const portNow = { port: 0 };
        const { identity, machine, thread, session, dataDir, fake } = yield* stoppedMidTurn(
          "crashed",
          portNow,
        );
        // A Gram that crashed never wrote down what it left running.
        rmSync(join(dataDir, "remote-access", "sessions.json"));
        const gram = yield* runningGram(dataDir, undefined, true);
        portNow.port = gram.port;
        // The machine dials in after the start has already asked its thread to go on.
        yield* dialIn(gram.port, identity, machine.service);
        const resumed = yield* eventually(
          "the session that goes on",
          Effect.sync(() => fake.sessions.find((s) => s !== session && s.sent.length > 0)),
        );
        expect(resumed.options.threadId).toBe(thread.id);
        expect(resumed.options.resumeId).toBeDefined();
        expect(session.closed, "two agents at work on one thread").toBe(true);
        expect(resumed.sent.map((input) => input.text)).toEqual([
          expect.stringContaining("Gram restarted while your turn was running"),
        ]);
        yield* resumed.completeTurn("Reviewed.");
        const ended = yield* eventually(
          "the continued turn's end",
          Effect.map(ThreadStore.pipe(Effect.flatMap((s) => s.lastTurn(thread.id))), (turn) =>
            turn?.endedAt === undefined ? undefined : turn,
          ).pipe(Effect.provideContext(gram.context)),
        );
        expect(ended.reason).toBe("completed");
        expect(fake.sessions).toHaveLength(2);
      }).pipe(Effect.scoped),
    60_000,
  );
});
