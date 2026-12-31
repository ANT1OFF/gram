// A started thread moved onto an ACP agent and back (`startFreshOn`), with Antigravity's real host
// over a synthetic `agy acp`: no CLI, no sign-in, no provider.
import { describe, expect, it } from "@effect/vitest";
import { makeAntigravityHost } from "@gram/agents/antigravity";
import { MessageId, type ModelRef, type ThreadId } from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { COPILOT_REMOVED } from "../host/session-gates.ts";
import { AgentHosts } from "./agent-hosts.ts";
import { FakeAgentAdapter, FakeAgentControl } from "./fake-agent.ts";
import { makeRuntimeTestLayer, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";
import { ThreadStore } from "../persistence/thread-store.ts";

type Handlers = {
  notification(method: string, params: Record<string, unknown>): void;
};

/** A stand-in `agy acp`: lists one model, opens sessions and answers each prompt with a line. */
const syntheticAgy = () => {
  const prompts: Array<string> = [];
  const methods: Array<string> = [];
  let opened = 0;
  const start = (input: { readonly handlers: Handlers }) => ({
    request: async (method: string, params: Record<string, unknown>) => {
      methods.push(method);
      switch (method) {
        case "initialize":
          return { agentCapabilities: { sessionCapabilities: { resume: {} } } };
        case "session/new":
        case "session/resume":
          opened += 1;
          return {
            sessionId: `agy-session-${opened}`,
            configOptions: [
              {
                id: "model",
                currentValue: "gemini-test",
                options: [{ value: "gemini-test", name: "Gemini Test" }],
              },
            ],
          };
        case "session/prompt": {
          const blocks = params["prompt"] as ReadonlyArray<{ type: string; text?: string }>;
          prompts.push(
            blocks.flatMap((block) => (block.text === undefined ? [] : [block.text])).join(""),
          );
          input.handlers.notification("session/update", {
            sessionId: params["sessionId"],
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "On it." },
            },
          });
          return { stopReason: "end_turn" };
        }
        default:
          return {};
      }
    },
    notify: () => {},
    ended: new Promise<string>(() => {}),
    pid: 1,
    stop: async () => {},
  });
  return { prompts, methods, start };
};

/** The fake agent for every kind but Antigravity, which runs its own host over `agy`. */
const hostsWith = (agy: ReturnType<typeof syntheticAgy>) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const hosts = yield* AgentHosts;
      const control = yield* FakeAgentControl;
      const antigravity = yield* makeAntigravityHost({
        binary: Effect.succeed("agy"),
        env: Effect.succeed({}),
        start: agy.start,
        newMessageId: () => MessageId.make(randomUUID()),
      });
      return Context.make(
        AgentHosts,
        AgentHosts.of({
          get: (kind) =>
            kind === "antigravity"
              ? Effect.succeed(antigravity)
              : kind === "copilot"
                ? AgentHosts.fromHosts([]).get(kind)
                : hosts.get(kind),
        }),
      ).pipe(Context.add(FakeAgentControl, control));
    }),
  ).pipe(Layer.provide(FakeAgentAdapter));

const ANTIGRAVITY: ModelRef = { agent: "antigravity", model: "gemini-test" };

const withFolder = <A, E, R>(body: (folder: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-acp-switch-"))),
    body,
    (folder) => Effect.sync(() => rmSync(folder, { recursive: true, force: true })),
  );

const idle = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    yield* waitFor("idle", runtimes.status(threadId).pipe(Effect.map((s) => s === "idle")));
  });

describe("a started thread on an ACP agent", () => {
  it.effect("moves from Claude to Antigravity, runs its next turn there, and moves back", () => {
    const agy = syntheticAgy();
    return withFolder((folder) =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const fake = yield* FakeAgentControl;
        const thread = yield* runtimes.create({
          projectRoot: folder,
          checkout: { kind: "main", path: folder },
          input: { text: "sort the history by last activity" },
          mode: "acceptEdits",
        });
        const claude = yield* waitFor(
          "the first send",
          fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
        );
        yield* claude.completeTurn("Sorted.");
        yield* idle(thread.id);
        const before = yield* store.getThread(thread.id);

        const moved = yield* runtimes.startFreshOn(thread.id, ANTIGRAVITY);
        expect(moved.model).toEqual(ANTIGRAVITY);
        // The thread's mode is the one the new session opens in.
        expect(moved.mode).toBe("acceptEdits");
        expect(claude.closed).toBe(true);

        yield* runtimes.send(thread.id, { text: "now add a test" });
        const prompt = yield* waitFor(
          "the turn on Antigravity",
          Effect.sync(() => agy.prompts[0]),
        );
        expect(prompt).toContain("fresh Antigravity session");
        expect(prompt).toContain("sort the history by last activity");
        expect(prompt.endsWith("now add a test")).toBe(true);
        expect(agy.methods).toContain("session/new");
        expect(agy.methods).not.toContain("session/resume");
        yield* idle(thread.id);
        const onAgy = yield* store.getThread(thread.id);
        expect(onAgy.model).toEqual(ANTIGRAVITY);
        expect(onAgy.agentSessionId).toBeDefined();
        expect(onAgy.agentSessionId).not.toBe(before.agentSessionId);

        // And back: a fresh Claude session reads the turns Antigravity ran.
        const back = yield* runtimes.startFreshOn(thread.id, before.model);
        expect(back.model).toEqual(before.model);
        yield* runtimes.send(thread.id, { text: "ship it" });
        const again = yield* waitFor(
          "the turn back on Claude",
          fake.latest(thread.id).pipe(Effect.map((s) => s !== claude && s.sent.length === 1 && s)),
        );
        expect(again.options.model).toEqual(before.model);
        expect(again.options.resumeId).toBeUndefined();
        const text = again.sent[0]!.text;
        expect(text).toContain("continues here in a fresh Claude Code session");
        expect(text).toContain("now add a test");
        expect(text).toContain("On it.");
        expect(text.endsWith("ship it")).toBe(true);

        const handoffs = (yield* store.messagesWithParts(thread.id, ["data-handoff"])).flatMap(
          (m) => m.parts.flatMap((part) => (part.type === "data-handoff" ? [part.data] : [])),
        );
        expect(handoffs).toEqual([
          expect.objectContaining({ previousAgent: "claude", agent: "antigravity" }),
          expect.objectContaining({ previousAgent: "antigravity", agent: "claude" }),
        ]);
      }),
    ).pipe(Effect.provide(makeRuntimeTestLayer(undefined, undefined, undefined, hostsWith(agy))));
  });

  it.effect("moves off GitHub Copilot, which Gram no longer runs, with the turns it had", () =>
    withFolder((folder) =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const fake = yield* FakeAgentControl;
        const thread = yield* runtimes.create({
          projectRoot: folder,
          checkout: { kind: "main", path: folder },
          input: { text: "sort the history" },
        });
        const first = yield* waitFor(
          "the first send",
          fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
        );
        yield* first.completeTurn("Sorted.");
        yield* idle(thread.id);
        const { model } = yield* store.getThread(thread.id);
        yield* store.updateThread(thread.id, (t) => ({
          ...t,
          model: { agent: "copilot", model: "gpt-test" },
        }));
        const switched = yield* Effect.flip(runtimes.switchAgent(thread.id, model));
        expect(switched.message).toBe(COPILOT_REMOVED);

        expect((yield* runtimes.startFreshOn(thread.id, model)).model).toEqual(model);
        yield* runtimes.send(thread.id, { text: "ship it" });
        const again = yield* waitFor(
          "the turn on the new agent",
          fake.latest(thread.id).pipe(Effect.map((s) => s !== first && s.sent.length === 1 && s)),
        );
        expect(again.sent[0]!.text).toContain("sort the history");
        expect(again.sent[0]!.text.endsWith("ship it")).toBe(true);
      }),
    ).pipe(
      Effect.provide(
        makeRuntimeTestLayer(undefined, undefined, undefined, hostsWith(syntheticAgy())),
      ),
    ),
  );

  it.effect("refuses a worker an agent that isn't admitted as one, leaving it where it was", () => {
    const agy = syntheticAgy();
    return withFolder((folder) =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const fake = yield* FakeAgentControl;
        const made = yield* runtimes.create({
          projectRoot: folder,
          checkout: { kind: "main", path: folder },
          input: { text: "one" },
        });
        const session = yield* waitFor(
          "the first send",
          fake.latest(made.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
        );
        yield* session.completeTurn("done");
        yield* idle(made.id);
        const worker = yield* store.updateThread(made.id, (t) => ({
          ...t,
          spawnedBy: { threadId: "t-orchestrator" as ThreadId, feature: "f" },
        }));
        const other = { agent: "unadmitted", model: "m" } as unknown as ModelRef;
        const refused = yield* Effect.flip(runtimes.startFreshOn(worker.id, other));
        expect(refused.message).toContain("isn't admitted as a worker");
        const after = yield* store.getThread(worker.id);
        expect(after.model).toEqual(worker.model);
        expect(after.agentSessionId).toBe(worker.agentSessionId);
        expect(session.closed).toBe(false);
        expect(agy.methods).toEqual([]);
      }),
    ).pipe(Effect.provide(makeRuntimeTestLayer(undefined, undefined, undefined, hostsWith(agy))));
  });
});
