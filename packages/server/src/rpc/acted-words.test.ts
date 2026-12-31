// Whoever acts in a thread, or in the workspace of an orchestrator, has their words counted there
// before the act takes effect; reading one, or how it is listed, counts for nothing.
import { describe, expect, it } from "@effect/vitest";
import { GramRpcs, type ThreadId, type WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { WorkerHosts } from "../host/worker-host.ts";
import { markActor } from "../http/actor.ts";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import type { WordsAdded } from "../persistence/thread-words.ts";
import { HttpServerRequest } from "../platform/unstable.ts";
import { WORDLESS_RPCS } from "./acted-words.ts";
import { ActorGuard, FrontedSignIn, MEMBER_RPCS, VIEWER_RPCS } from "./actor-guard.ts";

const headers = markActor(HttpServerRequest.fromWeb(new Request("http://127.0.0.1/")), {
  id: "bo",
  name: "Bo",
  role: "member",
}).headers;

const acting = (
  action: string,
  payload: unknown,
  addThreadWords?: ThreadStoreShape["addThreadWords"],
) =>
  Effect.gen(function* () {
    const terminals = {
      list: () =>
        Effect.succeed([
          { terminalId: "term-1", threadId: "t1" },
          { terminalId: "term-2" },
          { terminalId: "term-ada", threadId: "t-ada" },
        ]),
    };
    const events: Array<string | readonly [ThreadId, WordsAdded | undefined]> = [];
    const store = {
      addThreadWords:
        addThreadWords ??
        ((id: ThreadId, added: WordsAdded | undefined) =>
          Effect.sync(() => void events.push([id, added]))),
      noteWorkspaceAct: (id: WorkspaceId, sources: ReadonlyArray<string>) =>
        Effect.sync(() => void events.push([id, ...sources].join(" "))),
      getWorkspace: (id: WorkspaceId) =>
        Effect.succeed({
          workspace: { id, orchestratorThreadId: "t-orchestrator" },
          ...(id === "w-ada" ? { owner: "ada" } : {}),
        }),
      getThread: (id: ThreadId) =>
        Effect.succeed({ id, ...(id === "t-ada" ? { workspaceId: "w-ada" } : {}) }),
      getDream: (id: string) => Effect.succeed({ id, workspaceId: "w-ada" }),
      appendActorEvents: () => Effect.succeed(1),
    } as unknown as ThreadStoreShape;
    const guard = yield* ActorGuard.pipe(
      Effect.provide(
        ActorGuard.layer.pipe(
          Layer.provide(
            Layer.succeed(WorkerHosts, {
              placed: { terminals },
            } as unknown as WorkerHosts["Service"]),
          ),
          Layer.provide(Layer.succeed(ThreadStore, store)),
          Layer.provide(
            Layer.succeed(FrontedSignIn, { config: undefined, active: Effect.succeed(true) }),
          ),
        ),
      ),
    );
    const rpc = GramRpcs.requests.get(action);
    const call = Effect.sync(() => void events.push("done"));
    const exit = yield* Effect.exit(
      guard(call as never, { rpc, payload, headers } as never) as Effect.Effect<unknown>,
    );
    return { events, ok: Exit.isSuccess(exit) };
  });

const BO = { people: ["bo"] };

/** `payload` as the call's own schema takes it, which refuses a field the call never has. */
const sent = (action: string, payload: unknown): unknown =>
  Schema.decodeUnknownSync(GramRpcs.requests.get(action)!.payloadSchema, {
    onExcessProperty: "error",
  })(payload);

describe("a call on another person's workspace", () => {
  it.effect.each([
    ["thread.send", { threadId: "t-ada", clientMessageId: "c1", input: { text: "hi" } }],
    ["thread.interrupt", { threadId: "t-ada" }],
    ["terminal.input", { terminalId: "term-ada", data: "rm" }],
    ["browserView.input", { threadId: "t-ada", inputs: [] }],
    ["orchestrator.setPaused", { workspaceId: "w-ada", paused: true }],
    ["question.answer", { workspaceId: "w-ada", question: "Which?", answer: "This." }],
    ["dream.discard", { dreamId: "dream-ada" }],
  ] as ReadonlyArray<readonly [string, unknown]>)(
    "is refused before %s does anything",
    ([action, payload]) =>
      Effect.gen(function* () {
        expect(yield* acting(action, sent(action, payload))).toEqual({ events: [], ok: false });
      }),
  );

  it.effect.each([
    ["orchestrator.ledger", { workspaceId: "w-ada" }],
    ["thread.history", { threadId: "t-ada" }],
    ["git.prDetail", { threadId: "t-ada" }],
    ["thread.hydrate", { threadId: "t-ada" }],
  ] as ReadonlyArray<readonly [string, unknown]>)("lets %s read", ([action, payload]) =>
    Effect.gen(function* () {
      expect(yield* acting(action, payload)).toEqual({ events: ["done"], ok: true });
    }),
  );
});

describe("the words of a person who acts in a thread", () => {
  it.effect.each([
    ["thread.send", { threadId: "t1", clientMessageId: "c1", input: { text: "hi" } }],
    ["thread.steer", { threadId: "t1", clientMessageId: "c1", input: { text: "hi" } }],
    ["thread.queue.edit", { threadId: "t1", itemId: "q1", input: { text: "hi" } }],
    ["thread.addWait", { threadId: "t1", messageId: "m1", title: "x" }],
    ["thread.resolveWait", { threadId: "t1", id: "w-1" }],
    ["thread.setPlan", { threadId: "t1", plan: { goal: "x", steps: [] } }],
    ["thread.rename", { threadId: "t1", title: "x" }],
    ["terminal.open", { threadId: "t1", cols: 80, rows: 24 }],
    ["terminal.input", { terminalId: "term-1", data: "rm" }],
    ["browserView.input", { threadId: "t1", inputs: [] }],
    ["task.dismiss", { threadId: "t1", taskId: "k1" }],
  ] as ReadonlyArray<readonly [string, unknown]>)(
    "count before %s takes effect",
    ([action, payload]) =>
      Effect.gen(function* () {
        expect(yield* acting(action, sent(action, payload))).toEqual({
          events: [["t1", BO], "done"],
          ok: true,
        });
      }),
  );

  it.effect("count for no thread in a terminal of none", () =>
    Effect.gen(function* () {
      const { events } = yield* acting("terminal.input", { terminalId: "term-2", data: "x" });
      expect(events).toEqual(["done"]);
    }),
  );

  it.effect.each([
    ["workspace.save", { id: "w1", name: "New", projectIds: ["p"], homeProjectId: "p" }],
    ["orchestrator.setPaused", { workspaceId: "w1", paused: true }],
    ["question.answer", { workspaceId: "w1", question: "Which?", answer: "This." }],
    ["workerQuestion.answer", { workspaceId: "w1", questionId: "q", answer: "This." }],
  ] as ReadonlyArray<readonly [string, unknown]>)(
    "count for the workspace's orchestrator with %s",
    ([action, payload]) =>
      Effect.gen(function* () {
        const { events } = yield* acting(action, sent(action, payload));
        // Again once it is done: a digest taken in between hasn't heard of it.
        const changed = "w1 person:bo";
        expect(events).toEqual([changed, ["t-orchestrator", BO], "done", changed]);
      }),
  );

  it.effect.each(["thread.subscribe", "thread.markUnread", "thread.pin", "git.prDetail"])(
    "aren't in %s",
    (action) =>
      Effect.gen(function* () {
        expect((yield* acting(action, { threadId: "t1" })).events).toEqual(["done"]);
      }),
  );

  it.effect("stop the act when they can't be recorded", () =>
    Effect.gen(function* () {
      const refused = yield* acting("thread.send", { threadId: "t1" }, () =>
        Effect.die(new Error("disk full")),
      );
      expect(refused).toEqual({ events: [], ok: false });
    }),
  );
});

describe("a call that names no thread", () => {
  const names = /^(threadId|orchestratorThreadId|threadIds|workspaceId|terminalId|target|answers)$/;
  it("is one whose words reach none, or is found by what it names", () => {
    const unseen = [...MEMBER_RPCS].filter((tag) => {
      if (WORDLESS_RPCS.has(tag)) return false;
      const { payloadSchema } = GramRpcs.requests.get(tag)! as unknown as {
        payloadSchema: { fields?: Record<string, unknown> };
      };
      return !Object.keys(payloadSchema.fields ?? {}).some((key) => names.test(key));
    });
    const itsMessageCounts = ["thread.create"];
    const namesItsWorkspaceById = ["workspace.save"];
    const threadsKeepTheirRecord = ["threads.closed.reopen"];
    const memoryAndDocsTheAgentReads = [
      "docs.archiveOlderThan",
      "dream.adopt",
      "dream.cancel",
      "dream.discard",
      "dream.merge",
      "dream.revert",
      "dream.review",
    ];
    const foldersAndLabels = [
      "git.fastForward",
      "git.fetchBase",
      "git.upstreamSync",
      "labels.remove",
      "labels.upsert",
      "pr.checkout",
      "projects.add",
      "projects.clone",
      "projects.forget",
      "projects.saveScripts",
      "projects.setBookmarked",
      "worktree.cleanUp",
      "worktree.remove",
    ];
    expect(unseen.toSorted()).toEqual(
      [
        ...itsMessageCounts,
        ...namesItsWorkspaceById,
        ...threadsKeepTheirRecord,
        ...memoryAndDocsTheAgentReads,
        ...foldersAndLabels,
      ].toSorted(),
    );
  });
});

describe("the calls that bring no words", () => {
  it("are ones a member may make, and none that sends, answers or writes", () => {
    const known = new Set(GramRpcs.requests.keys());
    expect([...WORDLESS_RPCS].filter((tag) => !known.has(tag))).toEqual([]);
    expect([...WORDLESS_RPCS].filter((tag) => VIEWER_RPCS.has(tag))).toEqual([]);
    const writes =
      /\.(send|steer|respond\w*|answer|set\w*|create\w*|close|remove|delete|save|write|upsert|add\w*|open|input|run|merge\w*|push|start\w*|adopt|restore|edit|rename|rewind|interrupt|dismiss|accept|resolve\w*|ask|control|undo\w*)$/;
    const allowed = new Set(["pages.open", "fs.resolve", "pr.mergeOptions"]);
    expect([...WORDLESS_RPCS].filter((tag) => writes.test(tag) && !allowed.has(tag))).toEqual([]);
    expect([...MEMBER_RPCS].filter((tag) => tag.startsWith("thread.queue."))).not.toEqual([]);
  });
});
