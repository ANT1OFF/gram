import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_CHARTER,
  type GramUIMessage,
  type GramUIMessageChunk,
  MessageId,
  type PendingRequest,
  type QueueItemId,
  type RequestId,
  type Thread,
  ThreadId,
  type TurnId,
  type WorkspaceId,
} from "@gram/contracts";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { MessageAccumulator } from "../runtime/message-accumulator.ts";
import { ServerRecords } from "./server-records.ts";
import { clonedTestDatabase } from "./test-database.ts";
import { ThreadStore } from "./thread-store.ts";

type Store = ThreadStore | ServerRecords;

type NewStore = Effect.Effect<Layer.Layer<Store, unknown>, never, Scope.Scope>;

const T1 = ThreadId.make("t1");
const WS = "w1" as WorkspaceId;
const REPLY = MessageId.make("reply");
const TURN = "turn-1" as TurnId;

const addThread = (id: ThreadId = T1, more: Partial<Thread> = {}) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const project = yield* store.ensureProject({ root: "/work/repo", name: "repo" });
    return yield* store.insertThread({
      id,
      projectId: project.id,
      title: "rewrite",
      userNamed: false,
      model: { agent: "claude", model: "opus" },
      mode: "default",
      checkout: { kind: "main", path: "/work/repo" },
      labels: [],
      pinned: false,
      parked: false,
      unread: false,
      createdAt: 1,
      lastActivityAt: 1,
      ...more,
    });
  });

const user = (id: string, text: string): GramUIMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
});

const request = (id: string): PendingRequest => ({
  kind: "question",
  id: id as RequestId,
  questions: [{ question: `Which ${id}?`, header: "Pick", options: [], multiSelect: false }],
});

const addWorkspace = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const { id } = yield* store.ensureProject({ root: "/work/repo", name: "repo" });
  yield* store.putWorkspace({
    workspace: { id: WS, name: "Shop", projectIds: [id], homeProjectId: id, createdAt: 1 },
    charter: DEFAULT_CHARTER,
  });
});

const NASTY = 'quote " backslash \\ slash / tab \t newline \n nul-ish \u0001 é 🦀 \u2028';

const REPLY_CHUNKS: ReadonlyArray<GramUIMessageChunk> = [
  { type: "start", messageId: REPLY, messageMetadata: { agent: "claude", model: "opus" } },
  { type: "start-step" },
  { type: "reasoning-start", id: "r" },
  { type: "reasoning-delta", id: "r", delta: "thinking " },
  { type: "reasoning-end", id: "r" },
  { type: "text-start", id: "a" },
  { type: "text-delta", id: "a", delta: NASTY },
  { type: "text-end", id: "a" },
  {
    type: "tool-input-available",
    toolCallId: "c1",
    toolName: "Bash",
    input: { command: NASTY, n: 0.1, big: 1e21, small: -1e-7, no: null, yes: true, list: [[], {}] },
    dynamic: true,
  },
  { type: "text-start", id: "b" },
  { type: "text-delta", id: "b", delta: "while it runs" },
  { type: "message-metadata", messageMetadata: { "odd.key $[0]": "kept" } as never },
  { type: "tool-output-available", toolCallId: "c1", output: { out: NASTY }, dynamic: true },
  { type: "text-end", id: "b" },
  {
    type: "message-metadata",
    messageMetadata: { toolTimes: { c1: { start: 1, end: 2 } } as never },
  },
  { type: "message-metadata", messageMetadata: { model: "sonnet" } },
  { type: "text-start", id: "e" },
  { type: "text-end", id: "e" },
  { type: "finish-step" },
];

const plain = (message: GramUIMessage | undefined): unknown =>
  message === undefined ? undefined : JSON.parse(JSON.stringify(message));

const NOTHING = { parts: [], metadata: {}, toolTimes: {} };

const stream = (every: number) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const reply = new MessageAccumulator(REPLY);
    let open = false;
    for (const [at, chunk] of REPLY_CHUNKS.entries()) {
      reply.apply(chunk);
      if ((at + 1) % every !== 0 && at < REPLY_CHUNKS.length - 1) continue;
      const delta = reply.delta();
      if (!open || delta === undefined) yield* store.openMessage(T1, reply.snapshot(), TURN);
      else expect(yield* store.appendToMessage(T1, REPLY, delta)).toBe(true);
      open = true;
      reply.saved();
      expect(plain(yield* store.getMessage(T1, REPLY))).toEqual(plain(reply.snapshot()));
    }
    return reply;
  });

const storeContract = (kind: string, newStore: NewStore) => {
  const once = <A, E>(test: Effect.Effect<A, E, Store | Scope.Scope>) =>
    Effect.flatMap(newStore, (store) => Effect.scoped(test.pipe(Effect.provide(store))));

  describe(`the store's port, kept in ${kind}`, () => {
    describe("a message being written", () => {
      it.effect.each([1, 2, 5, 100])("reads whole after each save of %i chunks", (every) =>
        once(
          Effect.gen(function* () {
            yield* addThread();
            const store = yield* ThreadStore;
            const reply = yield* stream(every);
            reply.apply({ type: "finish" });
            const last = reply.delta();
            expect(last).toBeDefined();
            const rev = yield* store.settleMessage(T1, REPLY, last!);
            expect((yield* store.feedRevision(T1))?.rev).toBe(rev);
            expect(plain(yield* store.getMessage(T1, REPLY))).toEqual(plain(reply.snapshot()));
            expect(yield* store.appendToMessage(T1, REPLY, NOTHING)).toBe(false);
            expect(yield* store.settleMessage(T1, REPLY, NOTHING)).toBeUndefined();
          }),
        ),
      );

      it.effect("reads the same from every place a transcript is read", () =>
        once(
          Effect.gen(function* () {
            yield* addThread();
            const store = yield* ThreadStore;
            yield* store.startTurn(T1, TURN, 5);
            const before = yield* store.upsertMessage(T1, user("u1", "go"), TURN);
            const reply = plain((yield* stream(3)).snapshot());
            yield* store.refreshSearch(T1, REPLY);
            const last = (messages: ReadonlyArray<GramUIMessage> | undefined) =>
              plain(messages?.at(-1));
            expect(last(yield* store.listMessages(T1))).toEqual(reply);
            expect(last(yield* store.lastMessages(T1, 1))).toEqual(reply);
            expect(last(yield* store.firstMessages(T1, 2))).toEqual(reply);
            expect(last(yield* store.turnMessages(T1, TURN))).toEqual(reply);
            expect(last((yield* store.recentMessages(T1, 5)).messages)).toEqual(reply);
            expect(last(yield* store.messagesSince(T1, before, 10))).toEqual(reply);
            expect(last(yield* store.messagesWithParts(T1, ["dynamic-tool"]))).toEqual(reply);
            const stored = yield* store.storedMessages(T1, { afterSeq: 0, limit: 10 });
            expect(plain(stored.at(-1)?.message)).toEqual(reply);
            const size = Buffer.byteLength(JSON.stringify(reply));
            for (const [leastBytes, ids] of [
              [size - 200, [REPLY]],
              [size + 200, []],
            ] as const) {
              const large = yield* store.storedMessages(T1, { afterSeq: 0, limit: 10, leastBytes });
              expect(large.map((one) => one.message.id)).toEqual(ids);
            }
            const moved = yield* store.exportHistory(T1);
            expect(plain(moved.messages.at(-1)?.message)).toEqual(reply);

            const T2 = ThreadId.make("t2");
            yield* addThread(T2);
            const [, copied] = yield* store.copyMessages(T1, T2, REPLY);
            expect(copied?.parts).toEqual((reply as GramUIMessage).parts);
            expect(plain(yield* store.getMessage(T2, copied!.id))).toEqual(plain(copied));

            const closing = yield* store.getThread(T1);
            yield* store.closeThread(T1, 10);
            expect(last(yield* store.listClosedMessages(T1))).toEqual(reply);
            yield* store.insertThread(closing);
            yield* store.restoreClosedHistory(T1);
            expect(last(yield* store.listMessages(T1))).toEqual(reply);
          }),
        ),
      );

      it.effect("takes a feed revision when it opens and settles, and none between", () =>
        once(
          Effect.gen(function* () {
            yield* addThread();
            const store = yield* ThreadStore;
            const opened = yield* store.openMessage(T1, user("m", "one"));
            const delta = { ...NOTHING, parts: [{ at: 1, part: { type: "text", text: "two" } }] };
            expect(yield* store.appendToMessage(T1, "m", delta)).toBe(true);
            yield* store.refreshSearch(T1, "m");
            expect((yield* store.feedRevision(T1))?.rev).toBe(opened);
            const settled = yield* store.settleMessage(T1, "m", NOTHING);
            expect(settled).toBeGreaterThan(opened);
            expect((yield* store.messagesSince(T1, opened, 10))?.map((m) => m.id)).toEqual(["m"]);
          }),
        ),
      );

      it.effect("adds nothing to a message that isn't open or isn't there", () =>
        once(
          Effect.gen(function* () {
            yield* addThread();
            const store = yield* ThreadStore;
            yield* store.upsertMessage(T1, user("whole", "all of it"));
            const delta = { ...NOTHING, parts: [{ at: 0, part: { type: "text", text: "no" } }] };
            for (const id of ["whole", "missing"]) {
              expect(yield* store.appendToMessage(T1, id, delta)).toBe(false);
              expect(yield* store.settleMessage(T1, id, delta)).toBeUndefined();
              expect(yield* store.stampMessage(T1, "missing", { a: 1 })).toBeUndefined();
            }
            expect(yield* store.listMessages(T1)).toEqual([user("whole", "all of it")]);
          }),
        ),
      );

      it.effect("is replaced by a whole write, and dropped with its place in the thread", () =>
        once(
          Effect.gen(function* () {
            yield* addThread();
            const store = yield* ThreadStore;
            yield* stream(2);
            yield* store.upsertMessage(T1, { ...user(REPLY, "over"), role: "assistant" });
            expect((yield* store.getMessage(T1, REPLY))?.parts).toEqual([
              { type: "text", text: "over" },
            ]);
            yield* stream(2);
            yield* store.truncateMessagesFrom(T1, REPLY);
            expect(yield* store.listMessages(T1)).toEqual([]);
            yield* store.openMessage(T1, { ...user(REPLY, "new"), role: "assistant" });
            expect((yield* store.getMessage(T1, REPLY))?.parts).toHaveLength(1);
          }),
        ),
      );

      it.effect("takes stamps on its metadata, open or settled", () =>
        once(
          Effect.gen(function* () {
            yield* addThread();
            const store = yield* ThreadStore;
            yield* store.upsertMessage(T1, user("bare", "no metadata"));
            const stamped = yield* store.stampMessage(T1, "bare", {
              'odd "key".[0]': NASTY,
              completedAt: 7,
              left: undefined,
            });
            expect(stamped?.message.metadata).toEqual({ 'odd "key".[0]': NASTY, completedAt: 7 });
            expect((yield* store.feedRevision(T1))?.rev).toBe(stamped?.rev);
            const reply = yield* stream(4);
            const over = yield* store.stampMessage(T1, REPLY, { completedAt: 8 });
            expect(plain(over?.message)).toEqual({
              ...(plain(reply.snapshot()) as object),
              metadata: { ...(plain(reply.snapshot()) as GramUIMessage).metadata, completedAt: 8 },
            });
            expect(plain(yield* store.getMessage(T1, REPLY))).toEqual(plain(over?.message));
          }),
        ),
      );

      it.effect("keeps what was saved when the server stops mid-message", () =>
        Effect.gen(function* () {
          const store = yield* newStore;
          const saved = yield* Effect.scoped(
            Effect.andThen(addThread(), stream(4)).pipe(Effect.provide(store)),
          );
          yield* Effect.gen(function* () {
            const again = yield* ThreadStore;
            expect(plain(yield* again.getMessage(T1, REPLY))).toEqual(plain(saved.snapshot()));
          }).pipe(Effect.provide(store), Effect.scoped);
        }),
      );
    });

    describe("a thread", () => {
      it.effect("reads as it was last written, and a write that fails leaves it", () =>
        once(
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const inserted = yield* addThread();
            for (const title of ["one", "two", "three"]) {
              expect((yield* store.getThread(T1)).title).toBeDefined();
              const written = yield* store.updateThread(T1, (t) => ({ ...t, title }));
              expect(yield* store.getThread(T1)).toEqual(written);
              expect((yield* store.listThreads).map((t) => t.title)).toEqual([title]);
            }
            const before = yield* store.getThread(T1);
            expect(before.revision).toBeGreaterThan(inserted.revision!);
            const failed = yield* store
              .updateThread(T1, () => {
                throw new Error("no");
              })
              .pipe(Effect.exit);
            expect(failed._tag).toBe("Failure");
            expect(yield* store.getThread(T1)).toEqual(before);
            yield* store.removeThread(T1);
            expect((yield* store.getThread(T1).pipe(Effect.flip))._tag).toBe("ThreadNotFound");
          }),
        ),
      );

      it.effect("ends its turn once, and a start ends those left open", () =>
        once(
          Effect.gen(function* () {
            yield* addThread();
            const store = yield* ThreadStore;
            yield* store.startTurn(T1, TURN, 10);
            expect((yield* store.lastTurn(T1))?.endedAt).toBeUndefined();
            const usage = { tokens: { inputTokens: 3, outputTokens: 4 } };
            yield* store.endTurn(TURN, { endedAt: 20, reason: "completed", usage });
            yield* store.endTurn(TURN, { endedAt: 30, reason: "error" });
            expect(yield* store.listTurns(T1)).toEqual([
              { id: TURN, threadId: T1, startedAt: 10, endedAt: 20, reason: "completed" },
            ]);
            expect(yield* store.lastTurnUsage(T1)).toEqual(usage);
            yield* store.startTurn(T1, "turn-2" as TurnId, 40);
            expect(yield* store.closeOpenTurns(50, new Set([T1]))).toEqual([]);
            const closed = yield* store.closeOpenTurns(50);
            expect(closed.map((turn) => [turn.id, turn.reason])).toEqual([
              ["turn-2", "interrupted"],
            ]);
          }),
        ),
      );
    });

    it.effect("loads at a start what is queued and asked on every thread", () =>
      once(
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const ids = ["t1", "t2", "t3"].map((id) => ThreadId.make(id));
          for (const id of ids) yield* addThread(id);
          yield* store.putQueue(ids[1]!, [
            { id: "q1" as QueueItemId, input: { text: "next" } },
            { id: "q2" as QueueItemId, input: { text: "and then" } },
          ]);
          yield* store.putRequest(ids[2]!, request("second"), 2);
          yield* store.putRequest(ids[2]!, request("first"), 1);
          const loaded = yield* store.loadThreads;
          expect(loaded.threads).toEqual(yield* store.listThreads);
          const requests = yield* store.openRequests;
          expect([...loaded.queued]).toEqual([ids[1]]);
          expect([...requests.keys()]).toEqual([ids[2]]);
          expect(requests.get(ids[2]!)?.map((r) => r.id)).toEqual(["first", "second"]);
          expect(requests.get(ids[2]!)).toEqual(yield* store.listRequests(ids[2]!));
          expect(yield* store.removeRequest(ids[2]!, "first" as RequestId)).toBe(true);
          expect(yield* store.removeRequest(ids[2]!, "first" as RequestId)).toBe(false);
          yield* store.clearRequests();
          expect((yield* store.openRequests).size).toBe(0);
        }),
      ),
    );

    describe("what the other modules keep", () => {
      it.effect("keyed records replace and remove by key, each kind apart", () =>
        once(
          Effect.gen(function* () {
            const { checks, freezes, limits } = yield* ServerRecords;
            for (const [n, records] of [checks, freezes, limits].entries()) {
              expect(yield* records.all).toEqual([]);
              yield* records.put("a", `${n}`);
              yield* records.put("a", `${n} again`);
              yield* records.put("b", NASTY);
              yield* records.remove("missing");
              expect((yield* records.all).toSorted((x, y) => (x.key < y.key ? -1 : 1))).toEqual([
                { key: "a", data: `${n} again` },
                { key: "b", data: NASTY },
              ]);
              yield* records.remove("b");
            }
            expect(yield* checks.all).toEqual([{ key: "a", data: "0 again" }]);
          }),
        ),
      );

      it.effect("the account key stays the first one made", () =>
        once(
          Effect.gen(function* () {
            const { accountKey } = yield* ServerRecords;
            expect(yield* accountKey("first")).toBe("first");
            expect(yield* accountKey("second")).toBe("first");
          }),
        ),
      );

      it.effect("the limit history keeps the highest peak, and prunes both ends", () =>
        once(
          Effect.gen(function* () {
            const { limitHistory } = yield* ServerRecords;
            const row = {
              agent: "claude",
              limit_window: "five_hour",
              window_id: 1,
              utilization: 0.5,
              peak: 0.7,
              resets_at: null,
            };
            for (const bucket of [100, 200, 300]) yield* limitHistory.putWindow({ ...row, bucket });
            yield* limitHistory.putWindow({ ...row, bucket: 200, utilization: 0.2, peak: 0.2 });
            yield* limitHistory.putCredit({
              agent: "codex",
              bucket: 250,
              balance: 5,
              spent: 1,
              added: 0,
            });
            expect(yield* limitHistory.latestWindow("claude", "five_hour", 250)).toMatchObject({
              bucket: 200,
              utilization: 0.2,
              peak: 0.7,
            });
            expect(yield* limitHistory.latestWindow("claude", "weekly", 250)).toBeUndefined();
            expect((yield* limitHistory.latestCredit("codex", 300))?.balance).toBe(5);
            const { windows, credits, since } = yield* limitHistory.between(150, 300);
            expect(windows.map((w) => w.bucket)).toEqual([200, 300]);
            expect(credits).toHaveLength(1);
            expect(since).toBe(100);
            yield* limitHistory.prune(150, 260);
            const left = yield* limitHistory.between(0, 1_000);
            expect(left.windows.map((w) => w.bucket)).toEqual([200]);
            expect(left.since).toBe(200);
          }),
        ),
      );

      it.effect("the shared log numbers versions, and a write made durable goes whole or not", () =>
        once(
          Effect.gen(function* () {
            const { sharedLog } = yield* ServerRecords;
            const change = {
              path: "a.md",
              sha256: "one",
              size: 3,
              at: 1,
              hostId: undefined,
              threadId: undefined,
              conflict: false,
              refused: false,
              kept: true,
            };
            expect(yield* sharedLog.alive(WS)).toBe(false);
            expect(yield* sharedLog.append(WS, change)).toBeUndefined();
            yield* addWorkspace;
            expect(yield* sharedLog.append(WS, change)).toBe(1);
            const failed = yield* sharedLog
              .durably(
                sharedLog
                  .append(WS, { ...change, sha256: "lost" })
                  .pipe(Effect.andThen(Effect.fail("stop" as const))),
              )
              .pipe(Effect.flip);
            expect(failed).toBe("stop");
            expect(yield* sharedLog.last(WS)).toBe(1);
            yield* sharedLog.durably(
              Effect.all([
                sharedLog.append(WS, { ...change, sha256: "two", at: 2 }),
                sharedLog.append(WS, {
                  ...change,
                  sha256: undefined,
                  size: 0,
                  at: 3,
                  kept: false,
                  cause: "rm",
                }),
              ]),
            );
            expect(yield* sharedLog.last(WS)).toBe(3);
            expect((yield* sharedLog.tombstones(WS)).get("a.md")).toEqual({
              removed: "two",
              earlier: ["one"],
            });
            expect(yield* sharedLog.earlier(WS)).toEqual([
              { sha256: "one", replaced: 2 },
              { sha256: "two", replaced: 3 },
            ]);
            const page = yield* sharedLog.historyPage(WS, "a.md", 1, 1);
            expect([page.total, page.entries.map((entry) => entry.seq)]).toEqual([3, [2]]);
            yield* sharedLog.dropped(WS, ["one"]);
            expect(yield* sharedLog.claimed(WS)).toEqual(["two"]);
          }),
        ),
      );

      it.effect("the helper's outputs go with their card, and its counters add up", () =>
        once(
          Effect.gen(function* () {
            const { helper } = yield* ServerRecords;
            const store = yield* ThreadStore;
            const row = {
              threadId: T1,
              kind: "recap" as const,
              requestId: "ask" as RequestId,
              basis: "b",
              promptVersion: 1,
              model: "m",
              data: { text: NASTY },
              createdAt: 1,
            };
            yield* helper.putOutput(row);
            yield* addThread();
            yield* helper.putOutput(row);
            expect(yield* helper.getOutput(T1, "recap", row.requestId)).toBeUndefined();
            yield* store.putRequest(T1, request("ask"), 1);
            yield* helper.putOutput(row);
            expect(yield* helper.getOutput(T1, "recap", row.requestId)).toEqual(row);
            yield* store.removeRequest(T1, row.requestId);
            expect(yield* helper.getOutput(T1, "recap", row.requestId)).toBeUndefined();
            for (const day of ["2026-01-01", "2026-01-02", "2026-01-02"])
              yield* helper.addEvent(day, "recap", "shown", 2);
            expect(yield* helper.eventsSince("2026-01-02", "recap")).toEqual({ shown: 4 });
          }),
        ),
      );

      it.effect("a workspace's outputs come latest first, a page at a time", () =>
        once(
          Effect.gen(function* () {
            const { outputs } = yield* ServerRecords;
            yield* addWorkspace;
            yield* addThread(T1, { workspaceId: WS });
            const file = { kind: "file", source: "tool", mediaType: "text/plain", mtime: 1 };
            for (const [n, path] of ["/a", "/b", "/c"].entries())
              yield* outputs.put(T1, { ...file, path, size: n }, 10);
            yield* outputs.put(T1, { ...file, path: "/a", size: 9 }, 20);
            expect((yield* outputs.find(T1, "/a"))?.size).toBe(9);
            expect(yield* outputs.find(T1, "/none")).toBeUndefined();
            const query = { kind: undefined, after: undefined, limit: 2 };
            const first = yield* outputs.page(WS, query);
            expect(first.map((row) => row.path)).toEqual(["/a", "/c"]);
            const after = { at: first[1]!.at, seq: first[1]!.seq };
            const rest = yield* outputs.page(WS, { ...query, after });
            expect(rest.map((row) => [row.path, row.title])).toEqual([["/b", "rewrite"]]);
          }),
        ),
      );

      it.effect("search finds a message that is still being written once it is refreshed", () =>
        once(
          Effect.gen(function* () {
            yield* addThread();
            const { search } = yield* ServerRecords;
            const store = yield* ThreadStore;
            const found = (query: string) =>
              search
                .threads({ query })
                .pipe(Effect.map(({ hits }) => hits.map((h) => h.messageId)));
            yield* store.openMessage(T1, user("m", "flamegraph"));
            const delta = { ...NOTHING, parts: [{ at: 1, part: { type: "text", text: "heap" } }] };
            yield* store.appendToMessage(T1, "m", delta);
            expect(yield* found("flamegraph")).toEqual(["m"]);
            expect(yield* found("heap")).toEqual([]);
            expect(yield* store.refreshSearch(T1, "m")).toBe(true);
            expect(yield* found("heap")).toEqual(["m"]);
            yield* store.settleMessage(T1, "m", {
              ...NOTHING,
              parts: [{ at: 2, part: { type: "text", text: "allocator" } }],
            });
            expect(yield* found("allocator")).toEqual(["m"]);
            expect(yield* search.threads({ query: "heap", hidden: [T1] })).toMatchObject({
              hits: [],
            });
          }),
        ),
      );
    });
  });
};

storeContract(
  "SQLite",
  Effect.map(clonedTestDatabase, (file) => ThreadStore.layerSqlite(file)),
);

storeContract(
  "SQLite off the event loop, as the server runs it",
  Effect.map(clonedTestDatabase, (file) =>
    ThreadStore.layerSqlite(file, { writerOffLoop: true, checkpointOffLoop: true }).pipe(
      Layer.orDie,
    ),
  ),
);

it("no module outside the store sends a statement of its own", () => {
  const src = join(import.meta.dirname, "..");
  // The event sink's outbox is a database of its own, and the fixture fills one for benchmarks.
  const apart = /^(?:persistence|embedding)\/|^platform\/unstable\.ts$|^perf\/sqlite-fixture\.ts$/;
  const tests = /\.(?:test|testing)\.ts$|(?:^|\/)test-[^/]*\.ts$/;
  const sending = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !tests.test(file) && !apart.test(file))
    .filter((file) => /\bSqlClient\b/.test(readFileSync(join(src, file), "utf8")));
  expect(sending).toEqual([]);
});
