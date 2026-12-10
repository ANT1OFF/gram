import { MessageId, ThreadId, type AgentEvent } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vitest";

import type { AgentSession } from "../host.ts";
import { fakeLaunch, QUICK } from "./fake-launch.testing.ts";
import { openCopilotSession } from "./session.ts";

let ids = 0;

const open = (fake: ReturnType<typeof fakeLaunch>, mode?: "plan" | "default") =>
  openCopilotSession(
    {
      launch: fake.launch,
      newMessageId: () => MessageId.make(`ask-${++ids}`),
      timing: QUICK,
    },
    {
      threadId: ThreadId.make("t-asks"),
      cwd: fake.dir,
      ...(mode === undefined ? {} : { permissionMode: mode }),
    },
  );

/** The session's events, with a wait for the first that matches. */
const watch = (session: AgentSession) =>
  Effect.gen(function* () {
    const seen: Array<AgentEvent> = [];
    const waiters = new Set<() => void>();
    yield* Effect.forkScoped(
      Stream.runForEach(session.events, (event) =>
        Effect.sync(() => {
          seen.push(event);
          for (const wake of waiters) wake();
        }),
      ),
    );
    const until = (match: (event: AgentEvent) => boolean) =>
      Effect.promise(
        () =>
          new Promise<AgentEvent>((resolve) => {
            const look = () => {
              const found = seen.find(match);
              if (found === undefined) return;
              waiters.delete(look);
              resolve(found);
            };
            waiters.add(look);
            look();
          }),
      );
    const request = until((event) => event.type === "request").pipe(
      Effect.map((event) => (event.type === "request" ? event.request : undefined)),
    );
    const reply = until(
      (event) => event.type === "chunk" && event.chunk.type === "text-delta",
    ).pipe(
      Effect.map((event) =>
        event.type === "chunk" && event.chunk.type === "text-delta" ? event.chunk.delta : "",
      ),
    );
    return { seen, request, reply };
  });

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

describe("Copilot's questions", () => {
  it("asks on Gram's question card and gives the runtime the chosen answer", async () => {
    const fake = fakeLaunch();
    const reply = await run(
      Effect.gen(function* () {
        const session = yield* open(fake);
        const events = yield* watch(session);
        yield* session.send({ text: "ask: Which colour?" });
        const request = yield* events.request;
        expect(request).toMatchObject({
          kind: "question",
          questions: [
            { question: "Which colour?", options: [{ label: "red" }, { label: "blue" }] },
          ],
        });
        const id = request?.id ?? ("" as never);
        const typed = yield* session
          .respond(id, { kind: "question", answers: { "Which colour?": ["green"] } })
          .pipe(Effect.flip);
        expect(typed.message).toContain("choices");
        yield* session.respond(id, { kind: "question", answers: { "Which colour?": ["blue"] } });
        return yield* events.reply;
      }),
    );
    expect(reply).toContain('"answer":"blue"');
  });
});

describe("Copilot's plans", () => {
  it("asks a person before leaving plan mode, and goes on interactive in the mode picked", async () => {
    const fake = fakeLaunch();
    const result = await run(
      Effect.gen(function* () {
        const session = yield* open(fake, "plan");
        const events = yield* watch(session);
        yield* session.send({ text: "plan" });
        const request = yield* events.request;
        expect(request).toMatchObject({ kind: "plan" });
        const shown = request?.kind === "plan" ? request.plan : "";
        expect(shown).toContain("Do the thing");
        expect(shown).toContain("1. Do the thing");
        yield* session.respond(request?.id ?? ("" as never), {
          kind: "plan",
          decision: "approve",
          mode: "auto",
        });
        const reply = yield* events.reply;
        const mode = events.seen.find((event) => event.type === "mode");
        return { reply, mode };
      }),
    );
    expect(result.reply).toContain('"approved":true');
    expect(result.reply).toContain('"selectedAction":"interactive"');
    expect(result.mode).toEqual({ type: "mode", mode: "default" });
  });

  it("stays in plan mode when the plan is rejected", async () => {
    const fake = fakeLaunch();
    const reply = await run(
      Effect.gen(function* () {
        const session = yield* open(fake, "plan");
        const events = yield* watch(session);
        yield* session.send({ text: "plan" });
        const request = yield* events.request;
        yield* session.respond(request?.id ?? ("" as never), {
          kind: "plan",
          decision: "reject",
          message: "Smaller steps.",
          mode: "bypassPermissions",
        });
        const text = yield* events.reply;
        return { text, modes: events.seen.filter((event) => event.type === "mode") };
      }),
    );
    expect(reply.text).toContain('"approved":false');
    expect(reply.text).toContain("Smaller steps.");
    expect(reply.modes).toEqual([]);
  });

  it("answers a plan nobody answered before the turn stopped as not approved", async () => {
    const fake = fakeLaunch();
    const reply = await run(
      Effect.gen(function* () {
        const session = yield* open(fake, "plan");
        const events = yield* watch(session);
        yield* session.send({ text: "plan" });
        yield* events.request;
        yield* session.interrupt;
        return yield* events.reply;
      }),
    );
    expect(reply).toContain('"approved":false');
  });
});

describe("a question nobody answered", () => {
  it("fails at the runtime when the turn stops, rather than being answered", async () => {
    const fake = fakeLaunch();
    const reply = await run(
      Effect.gen(function* () {
        const session = yield* open(fake);
        const events = yield* watch(session);
        yield* session.send({ text: "ask: Which colour?" });
        yield* events.request;
        yield* session.interrupt;
        return yield* events.reply;
      }),
    );
    expect(reply).toContain("failed");
    expect(reply).not.toContain('"answer"');
  });
});
