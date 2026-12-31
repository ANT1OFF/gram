import { describe, expect, it } from "@effect/vitest";
import type { AgentEvent, GramUIMessageChunk, MessageId, Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeWorld, serverLayer, waitReal } from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { statementObservers, type ObservedStatement } from "../persistence/writer-worker.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";

const TOOLS = 30;
const OUTPUT = 2_300;

const messageId = "reply" as MessageId;
const chunk = (value: GramUIMessageChunk): AgentEvent => ({
  type: "chunk",
  messageId,
  chunk: value,
});

/** One step of a turn: a word or two on two of three, then a command with its output. */
const step = (n: number): ReadonlyArray<AgentEvent> => {
  const flags = { toolCallId: `call-${n}`, providerExecuted: true, dynamic: true } as const;
  const said: ReadonlyArray<GramUIMessageChunk> =
    n % 3 === 0
      ? []
      : [
          { type: "text-start", id: `text-${n}` },
          { type: "text-delta", id: `text-${n}`, delta: `Step ${n}: looking at the next file. ` },
          { type: "text-end", id: `text-${n}` },
        ];
  return [
    ...said,
    {
      type: "tool-input-available" as const,
      toolName: "Bash",
      input: { command: `sed -n 1,80p src/file-${n}.ts` },
      ...flags,
    },
    {
      type: "tool-output-available" as const,
      output: { stdout: `line "${n}"\n`.repeat(OUTPUT / 11), stderr: "", interrupted: false },
      ...flags,
    },
  ].map(chunk);
};

const note = (...line: ReadonlyArray<unknown>) =>
  appendFileSync(
    process.env["GRAM_TURN_COST"]!,
    `${line.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`,
  );

/** The bytes this process has asked the system to write, the database's log among them. */
const written = () => {
  try {
    return Number(/^wchar: (\d+)$/m.exec(readFileSync("/proc/self/io", "utf8"))?.[1]);
  } catch {
    return Number.NaN;
  }
};

const isWrite = (sql: string) => /^\s*(INSERT|UPDATE|DELETE|REPLACE)/i.test(sql);
const tally = (statements: ReadonlyArray<ObservedStatement>) => ({
  statements: statements.length,
  commits: statements.filter((s) => /^\s*COMMIT/i.test(s.sql)).length,
  bytesWritten: statements
    .filter((s) => isWrite(s.sql))
    .flatMap((s) => s.params)
    .reduce<number>((n, p) => n + (typeof p === "string" ? Buffer.byteLength(p) : 8), 0),
});

const recording = Effect.acquireRelease(
  Effect.sync(() => {
    const seen: ObservedStatement[] = [];
    const observe = (statement: ObservedStatement) => void seen.push(statement);
    statementObservers.add(observe);
    return { observe, take: () => seen.splice(0) };
  }),
  ({ observe }) => Effect.sync(() => statementObservers.delete(observe)),
);

const report = (label: string, statements: ReadonlyArray<ObservedStatement>) => {
  if (process.env["GRAM_TURN_COST"] === undefined) return;
  note(label, JSON.stringify(tally(statements)));
  const counts = Map.groupBy(statements, (s) => s.sql.replace(/\s+/g, " ").slice(0, 150));
  for (const [sql, all] of [...counts].toSorted((a, b) => b[1].length - a[1].length))
    note(`  ${String(all.length).padStart(4)} ${sql}`);
};

const fill = (dir: string, count: number) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const project = yield* store.ensureProject({ root: dir, name: "Synthetic" });
    for (let i = 0; i < count; i++) {
      const thread: Thread = {
        id: `synthetic-${i}` as ThreadId,
        projectId: project.id,
        title: `Synthetic task ${i}`,
        model: { agent: "claude", model: "synthetic" },
        userNamed: false,
        mode: "default",
        checkout: { kind: "main", path: dir },
        labels: [],
        pinned: false,
        parked: false,
        unread: false,
        createdAt: 1,
        lastActivityAt: 1,
      };
      yield* store.insertThread(thread);
    }
  });

const bootWith = (count: number) =>
  Effect.scoped(
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* fill(world.dir, count).pipe(
        Effect.provide(ThreadStore.layerSqlite(join(world.dir, "gram.db"))),
      );
      const { take } = yield* recording;
      yield* Layer.build(serverLayer(world, {}, undefined, { writerOffLoop: true }));
      yield* Effect.sleep("300 millis");
      const boot = take();
      report(`boot, ${count} threads`, boot);
      return tally(boot).statements;
    }),
  );

describe("what the store is asked for", () => {
  it.live(
    "a turn with 30 tool calls",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const context = yield* Layer.build(
          serverLayer(world, {}, undefined, { writerOffLoop: true }),
        );
        yield* Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const store = yield* ThreadStore;
          const fake = yield* FakeAgentControl;
          const thread = yield* runtimes.create({
            projectRoot: world.repo,
            checkout: { kind: "main", path: world.repo },
          });
          const idle = runtimes.status(thread.id).pipe(Effect.map((s) => s === "idle"));
          yield* waitReal("idle", idle);
          yield* Effect.sleep("300 millis");
          const { take } = yield* recording;
          const writtenBefore = written();
          const began = performance.now();
          yield* runtimes.send(thread.id, { text: "Read thirty files" });
          const session = yield* waitReal(
            "the send",
            fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
          );
          yield* Effect.sleep("300 millis");
          const send = take();
          const pace = Number(process.env["GRAM_TURN_COST_PACE_MS"] ?? "0");
          yield* session.emit(chunk({ type: "start", messageId }));
          for (let n = 0; n < TOOLS; n++) {
            const events = step(n);
            yield* session.emit(...events.slice(0, -1));
            yield* Effect.sleep(pace);
            yield* session.emit(...events.slice(-1));
            yield* Effect.sleep(pace / 4);
          }
          yield* Effect.sleep("300 millis");
          const stream = take();
          yield* session.emit(
            chunk({ type: "finish" }),
            { type: "turnEnd", reason: "completed" },
            { type: "status", status: "idle" },
          );
          yield* waitReal("idle again", idle);
          yield* Effect.sleep("300 millis");
          const end = take();
          const seconds = (performance.now() - began) / 1_000;
          report("send", send);
          report("stream", stream);
          report("end", end);
          const turn = [...send, ...stream, ...end];
          report("turn", turn);
          const stored = yield* store.getMessage(thread.id, messageId);
          if (process.env["GRAM_TURN_COST"] !== undefined)
            note(
              "message bytes",
              JSON.stringify(stored).length,
              "written",
              written() - writtenBefore,
            );
          expect(stored?.parts).toHaveLength(TOOLS + 20);
          // Paced, each part that finishes is an append of its own.
          if (pace > 0) return;
          // One append goes for each second the turn takes, however slow the machine.
          const appends = turn.filter((s) => s.sql.includes("INSERT INTO message_progress"));
          expect(appends.length).toBeLessThanOrEqual(seconds + 2);
          expect(turn.length - appends.length).toBeLessThan(60);
          expect(tally(turn).bytesWritten).toBeLessThan(100_000);
        }).pipe(Effect.provide(context));
      }),
    300_000,
  );

  it.live("a start with many threads", () =>
    Effect.gen(function* () {
      const few = yield* bootWith(10);
      const many = yield* bootWith(300);
      if (process.env["GRAM_TURN_COST"] !== undefined) note({ few, many });
      // The polls that run meanwhile differ by a few.
      expect(many - few).toBeLessThan(30);
    }),
  );
});
