// A memory update started while the orchestrator's machine is off, over a whole headless server and
// a real socket: its session waits for the machine and runs there, and one whose machine doesn't
// come back in time, or that was cancelled, doesn't run late.

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { RemoteAppTools } from "@gram/agents";
import { afterAll, describe, expect, it } from "@effect/vitest";
import { MessageId, type Thread } from "@gram/contracts";
import { ProcLive, WorktreesLive } from "@gram/git";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { eventually, hasGit } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl, makeFakeAgentAdapter } from "../runtime/fake-agent.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import {
  dialIn,
  dir,
  isWanted,
  joinedMachine,
  listMachines,
  machineService,
  makeProject,
  removeDir,
  runningGram,
} from "./test/headless-fixtures.ts";

afterAll(removeDir);

/** A headless Gram whose orchestrator has worked on a machine that is off now, with news to file. */
const machineOff = (name: string, machineWaitMs?: number) =>
  Effect.gen(function* () {
    const project = makeProject(name);
    const machineAgents = yield* Layer.build(makeFakeAgentAdapter());
    const fake = yield* FakeAgentControl.pipe(Effect.provideContext(machineAgents));
    const gram = yield* runningGram(join(dir, `${name}-data`), machineWaitMs);
    const identity = yield* joinedMachine(gram.port, gram.local);
    const tools: Array<RemoteAppTools> = [];
    const machine = yield* machineService(
      identity.hostId,
      gram.port,
      project.env,
      tools,
      name,
      randomUUID(),
    ).pipe(
      Effect.provideContext(machineAgents),
      Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive))),
    );
    const online = (on: boolean) =>
      eventually(
        on ? "the machine online" : "the machine off",
        Effect.map(listMachines(gram.port, gram.local), (machines) =>
          machines.some(
            (each) => (each.onlineSince !== undefined && each.models !== undefined) === on,
          ),
        ),
      );
    yield* gram.app["settings.set"]({
      patch: { agents: { recommendedSetup: { enabled: false } } },
    });
    const added = yield* gram.app["projects.add"]({ root: project.root });
    const orchestrator: Thread = yield* Effect.gen(function* () {
      yield* dialIn(gram.port, identity, machine.service);
      yield* online(true);
      const thread: Thread = yield* gram.app["workspace.startTask"]({
        target: { projectId: added.id },
        input: { text: "Plan the work." },
      });
      const session = yield* eventually(
        "the orchestrator's first message",
        Effect.sync(() =>
          fake.sessions.find((s) => s.options.threadId === thread.id && s.sent.length > 0),
        ),
      );
      yield* session.completeTurn("Planned.");
      return thread;
    }).pipe(Effect.scoped);
    yield* online(false);
    const workspaceId = orchestrator.workspaceId!;
    yield* Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.addWorkerReport(workspaceId, {
        threadId: orchestrator.id,
        state: "done",
        summary: "Releases go out on Tuesdays.",
        at: 1,
      });
    }).pipe(Effect.provideContext(gram.context));
    const wanted = isWanted(gram.port, gram.local, identity.hostId);
    return {
      gram,
      workspaceId,
      fake,
      wanted,
      hostId: identity.hostId,
      project,
      back: dialIn(gram.port, identity, machine.service),
    };
  });

describe.skipIf(!hasGit)("a memory update whose machine is off", () => {
  it.live(
    "waits for the machine and runs there once it is back",
    () =>
      Effect.gen(function* () {
        const { gram, workspaceId, fake, back } = yield* machineOff("off-then-back");
        const dream = yield* gram.app["dream.start"]({ workspaceId, kind: "dream" });
        const ran = () => fake.sessions.filter((s) => s.options.threadId === dream.threadId);
        yield* Effect.sleep("500 millis");
        expect(ran()).toEqual([]);
        const [waiting] = yield* gram.app["dream.list"]({ workspaceId });
        expect(waiting).toMatchObject({ id: dream.id, status: "running" });

        yield* back;
        const session = yield* eventually(
          "the memory update's prompt on the machine",
          Effect.sync(() => ran().find((s) => s.sent.length > 0)),
        );
        // Confined there as anywhere: its bounded tools only.
        expect(session.options).toMatchObject({ audience: "dream", dreamFilesOnly: true });
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "fails when it isn't back in time, and delivers only what a person wrote since",
    () =>
      Effect.gen(function* () {
        const { gram, workspaceId, fake, back } = yield* machineOff("off-too-long", 1500);
        const dream = yield* gram.app["dream.start"]({ workspaceId, kind: "dream" });
        yield* gram.app["thread.send"]({
          threadId: dream.threadId!,
          input: { text: "Synthetic follow-up." },
          clientMessageId: MessageId.make("synthetic-follow-up"),
        });
        yield* eventually(
          "the memory update failed",
          Effect.map(gram.app["dream.list"]({ workspaceId }), (dreams) =>
            dreams.find((each) => each.id === dream.id && each.status === "failed"),
          ),
        );
        yield* back;
        const texts = () =>
          fake.sessions
            .filter((s) => s.options.threadId === dream.threadId)
            .flatMap((s) => s.sent.map((input) => input.text));
        yield* eventually(
          "the person's message",
          Effect.sync(() => texts().length > 0),
        );
        yield* Effect.sleep("500 millis");
        expect(texts()).toEqual([expect.stringContaining("Synthetic follow-up.")]);
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "runs nothing once cancelled while it waited",
    () =>
      Effect.gen(function* () {
        const { gram, workspaceId, fake, back } = yield* machineOff("off-cancelled");
        const dream = yield* gram.app["dream.start"]({ workspaceId, kind: "dream" });
        yield* gram.app["dream.cancel"]({ dreamId: dream.id });
        yield* back;
        yield* Effect.sleep("2 seconds");
        expect(
          fake.sessions
            .filter((s) => s.options.threadId === dream.threadId)
            .flatMap((s) => s.sent.map((input) => input.text)),
        ).toEqual([]);
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "never asks for the machine where nobody asked for the update",
    () =>
      Effect.gen(function* () {
        const { gram, workspaceId, wanted, hostId, project } = yield* machineOff("off-unasked");
        const runtimes = Context.get(gram.context, ThreadRuntimes);
        const open = (unasked: boolean) =>
          runtimes.create({
            projectRoot: project.root,
            checkout: { kind: "main", path: project.root },
            model: { agent: "claude", model: "default" },
            mode: "acceptEdits",
            role: "dream",
            dreamHost: hostId,
            workspaceId,
            ...(unasked ? { startsNoMachine: true as const } : {}),
            input: { text: "Synthetic prompt." },
          });
        const refused = yield* open(true);
        yield* eventually(
          "the session refused",
          Effect.map(runtimes.status(refused.id), (status) => status === "error"),
        );
        expect(yield* wanted).toBe(false);
        // The same one, asked for by a person, does ask for it.
        yield* open(false);
        yield* eventually("the machine asked for", wanted);
      }).pipe(Effect.scoped),
    60_000,
  );
});
