import { describe, expect, it } from "@effect/vitest";
import {
  askQuestion,
  closeQuestion,
  FsError,
  NotFound,
  parseQuestions,
  type WorkspaceId,
} from "@gram/contracts";
import {
  QUESTIONS_VIEW_MAX_BYTES,
  QUESTIONS_VIEW_STALE,
  storedQuestionList,
} from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { makeAnswerOnce } from "../dream-handler.ts";
import { MEMORY_FILE_MAX_BYTES, memoryRevision, OrchestrationMemory } from "../memory.ts";
import { emptyOutbox, type OutboxState } from "../outbox.ts";
import { makeMemoryQuestions } from "./memory-questions.ts";
import { Orchestration } from "../service.ts";
import {
  makeWorld,
  openOrchestrator,
  outboxOf,
  withServer,
  type Server,
  type World,
} from "../test-harness.ts";

const inServer = <A, E>(body: (world: World) => Effect.Effect<A, E, Server | Scope.Scope>) =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    return yield* withServer(world, body(world));
  });

const byId = (content: string) =>
  Object.fromEntries(parseQuestions(content).map((question) => [question.id, question]));

describe("the orchestrator's questions in the store", () => {
  it.effect(
    "refuses a memory tool's edit to questions.md, which changes no question, and keeps it with the question tools",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const memory = yield* OrchestrationMemory;
          const { session, workspaceId } = yield* openOrchestrator(world);
          yield* session.callTool("ask_user", {
            question: "Which installer ships?",
          });
          yield* session.callTool("ask_user", {
            question: "Who signs the build?",
          });
          const read = (yield* session.callTool("memory_read", {
            path: "questions.md",
          })) as {
            readonly content: string;
            readonly revision: string;
          };
          const start = read.content.indexOf("## Q1");
          const end = read.content.indexOf("## Q2");
          const edited =
            read.content.slice(0, start) +
            read.content
              .slice(end)
              .replace(/## Q2 · open[^\n]*/, "## Q2 · decided 2026-11-21")
              .concat("Decided: the release team.\n");
          const refused = (tool: string, input: Record<string, unknown>) =>
            session.callTool(tool, { path: "questions.md", ...input }).pipe(
              Effect.flip,
              Effect.map((error) => String((error as { message?: unknown }).message)),
            );
          // A model asks with ask_user: an open entry a memory tool adds, such as a recap of
          // answers written under the open ones, would wait on the user in the Inbox.
          expect(
            yield* refused("memory_write", {
              content: `${edited}\n## Q7 · open\nIs arm64 in scope?\n`,
              revision: read.revision,
            }),
          ).toContain("not_allowed");
          expect(
            yield* refused("memory_write", {
              content: "# Questions\n\n- 2026-11-21, QA check: WQ1 answered by the user: Cedar.\n",
              revision: read.revision,
            }),
          ).toContain("not_allowed");
          // The file is a view of the store: closing an entry there, or taking one out, is refused
          // too, by every memory tool, with the tools that do it named.
          const closing = yield* refused("memory_write", {
            content: edited,
            revision: read.revision,
          });
          expect(closing).toContain("not_allowed");
          expect(closing).toContain("close_question");
          expect(yield* refused("memory_append", { text: "## Q8 · open\nShip it?" })).toContain(
            "not_allowed",
          );
          expect(
            yield* refused("memory_edit", { old: "## Q2 · open", new: "## Q2 · decided" }),
          ).toContain("not_allowed");
          expect(yield* refused("memory_delete", {})).toContain("not_allowed");

          const file = yield* memory.read(workspaceId, "questions.md");
          expect(file).toBe(read.content);
          const questions = byId(file);
          expect(questions.Q1).toMatchObject({
            open: true,
            text: "Which installer ships?",
          });
          expect(questions.Q2).toMatchObject({ open: true });
          expect(questions.Q7).toBeUndefined();

          const stored = (yield* outboxOf(workspaceId)).memoryQuestions;
          expect(stored?.entries.map((entry) => [entry.question.id, entry.question.open])).toEqual([
            ["Q1", true],
            ["Q2", true],
          ]);

          yield* session.callTool("close_question", {
            id: "Q2",
            answer: "The release team.",
            how: "decided",
          });
          yield* session.callTool("close_question", {
            id: "Q1",
            answer: "MSI.",
            how: "decided",
          });
          const orchestration = yield* Orchestration;
          expect(
            (yield* orchestration.memoryQuestions.list(workspaceId)).map((each) => each.open),
          ).toEqual([false, false]);
        }),
      ),
  );

  it.effect("takes a questions.md written before the store as it stands", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const memory = yield* OrchestrationMemory;
        const orchestration = yield* Orchestration;
        const { workspaceId } = yield* openOrchestrator(world);
        yield* memory.write(
          workspaceId,
          "questions.md",
          "# Questions\n\n## Open\n\n- Which installer ships?\n- [x] Who signs the build? (decided: release team)\n",
        );
        const listed = yield* orchestration.memoryQuestions.list(workspaceId);
        expect(listed.map((each) => [each.id, each.open])).toEqual([
          ["Q1", true],
          ["Q2", false],
        ]);
        expect((yield* outboxOf(workspaceId)).memoryQuestions?.entries).toHaveLength(2);
        expect(yield* memory.read(workspaceId, "questions.md")).toContain("## Q1 · open");
      }),
    ),
  );
});

const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (n: number) => `2026-${pad(1 + Math.floor((n - 1) / 28))}-${pad(1 + ((n - 1) % 28))}`;

/** `closed` answered entries in the file's shape, each with context, oldest first. */
const answeredEntries = (from: number, closed: number) =>
  Array.from(
    { length: closed },
    (_, index) =>
      `## Q${from + index} · answered ${dayOf(from + index)}\nWhich way does part ${from + index} of the build go?\n${"Context that matters. ".repeat(4)}\nAnswer: Part ${from + index} goes the first way.`,
  ).join("\n\n");

const fits = (file: string) =>
  expect(Buffer.byteLength(file)).toBeLessThanOrEqual(QUESTIONS_VIEW_MAX_BYTES);

const answerNow = makeAnswerOnce();
const sent = {
  deliver: () => Effect.succeed("sent" as const),
  holds: () => Effect.succeed(false),
};

describe("questions past what questions.md holds", () => {
  it.effect(
    "asks, answers, closes and reopens with hundreds of questions, the file staying in its cap",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const memory = yield* OrchestrationMemory;
          const orchestration = yield* Orchestration;
          const { session, workspaceId } = yield* openOrchestrator(world);
          const whole = `# Questions for the user\n\n## Q301 · open · 2026-12-01\nShip arm64?\n\n${answeredEntries(1, 300)}\n`;
          expect(Buffer.byteLength(whole)).toBeGreaterThan(MEMORY_FILE_MAX_BYTES);
          yield* orchestration.memoryQuestions.modify(workspaceId, () =>
            Effect.succeed({ content: whole, result: undefined }),
          );
          const fileNow = () => memory.read(workspaceId, "questions.md");
          fits(yield* fileNow());

          expect(
            yield* session.callTool("ask_user", { question: "Pin the runner image?" }),
          ).toMatchObject({ id: "Q302", updated: false });
          yield* answerNow(
            orchestration.memoryQuestions,
            workspaceId,
            { questionId: "Q301", question: "Ship arm64?", answer: "Yes." },
            "2026-12-13",
            sent,
          );
          yield* session.callTool("close_question", {
            id: "Q302",
            answer: "Not needed now.",
            how: "withdrawn",
          });
          // Q4 is long out of the file; its id still reopens it, and it shows open again.
          expect(byId(yield* fileNow()).Q4).toBeUndefined();
          expect(
            yield* session.callTool("ask_user", {
              id: "Q4",
              question: "Which way does part 4 of the build go now?",
            }),
          ).toMatchObject({ id: "Q4", updated: true, reopened: true });
          const file = yield* fileNow();
          fits(file);
          const shown = byId(file);
          expect(shown.Q4).toMatchObject({ open: true });
          expect(shown.Q301).toMatchObject({ open: false, closedAs: "answered", answer: "Yes." });
          expect(file).toContain("## Older questions");

          const all = yield* orchestration.memoryQuestions.list(workspaceId);
          expect(all).toHaveLength(302);
          expect(all.filter((each) => each.open).map((each) => each.id)).toEqual(["Q4"]);
          expect(all.find((each) => each.id === "Q302")).toMatchObject({
            open: false,
            closedAs: "withdrawn",
          });
          expect(all.find((each) => each.id === "Q5")).toMatchObject({
            open: false,
            answer: "Part 5 goes the first way.",
          });

          // An agent reads an old one from the store, by id or by its words.
          const old = (yield* session.callTool("memory_read", {
            path: "questions.md",
            question: "Q5",
          })) as { readonly content: string; readonly found: number };
          expect(old.found).toBe(1);
          expect(byId(old.content).Q5).toMatchObject({ answer: "Part 5 goes the first way." });
          const worded = (yield* session.callTool("memory_read", {
            path: "questions.md",
            question: "part 17",
          })) as { readonly content: string };
          expect(Object.keys(byId(worded.content))).toEqual(["Q17"]);
        }),
      ),
  );

  it.effect(
    "takes in a full file from before, and an edit's questions the store doesn't have, losing none",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const memory = yield* OrchestrationMemory;
          const orchestration = yield* Orchestration;
          const { session, workspaceId } = yield* openOrchestrator(world);
          // A file at the cap, from before the store: one more ask used to be refused.
          let legacy = `# Questions for the user\n\n## Q1 · open · 2026-11-01\nKeep both installers?\n\n`;
          let count = 1;
          while (Buffer.byteLength(legacy) < MEMORY_FILE_MAX_BYTES - 600) {
            count += 1;
            legacy += `${answeredEntries(count, 1)}\n\n`;
          }
          yield* memory.write(workspaceId, "questions.md", legacy);
          expect(
            yield* session.callTool("ask_user", { question: "Sign the build?" }),
          ).toMatchObject({ id: `Q${count + 1}` });
          const listed = yield* orchestration.memoryQuestions.list(workspaceId);
          expect(listed).toHaveLength(count + 1);
          expect(listed.filter((each) => each.open).map((each) => each.id)).toEqual([
            "Q1",
            `Q${count + 1}`,
          ]);
          expect(
            Buffer.byteLength(yield* memory.read(workspaceId, "questions.md")),
          ).toBeLessThanOrEqual(QUESTIONS_VIEW_MAX_BYTES);

          // An edit written past the store (a dream, a restored version) brings questions it
          // doesn't have: they are taken, and nothing it has goes.
          yield* memory.write(
            workspaceId,
            "questions.md",
            `# Questions\n\n## Q900 · open · 2026-12-13\nWhich region hosts the cache?\n\n## Q901 · decided 2026-12-13\nUse the old runner?\nDecided: no.\n`,
          );
          const after = yield* orchestration.memoryQuestions.list(workspaceId);
          expect(after).toHaveLength(count + 3);
          expect(after.filter((each) => each.open).map((each) => each.id)).toEqual([
            "Q1",
            `Q${count + 1}`,
            "Q900",
          ]);
          expect(after.find((each) => each.id === "Q901")).toMatchObject({
            open: false,
            answer: "no.",
          });
          expect(byId(yield* memory.read(workspaceId, "questions.md")).Q1).toMatchObject({
            open: true,
          });

          // A dream or a person rewriting the file closes, reopens and drops nothing: Q1 stays
          // open, Q901 closed, and every question the rewrite left out stays.
          const view = yield* memory.read(workspaceId, "questions.md");
          const rewritten = view
            .replace(/## Q1 · open[^\n]*/, "## Q1 · decided 2026-12-13")
            .replace(/## Q901 · decided[^\n]*/, "## Q901 · open · 2026-12-13")
            .replace(/## Q900 · open[^]*?(?=\n## )/, "");
          expect(parseQuestions(rewritten).map((each) => [each.id, each.open])).toContainEqual([
            "Q901",
            true,
          ]);
          expect(rewritten).toContain("## Q1 · decided");
          expect(rewritten).not.toContain("Q900");
          yield* memory.write(workspaceId, "questions.md", rewritten);
          expect(yield* orchestration.memoryQuestions.list(workspaceId)).toEqual(after);
          expect(yield* memory.read(workspaceId, "questions.md")).toBe(view);
        }),
      ),
  );
});

const broken = () => new FsError({ path: "questions.md", message: "Can't access memory" });

/** Memory with `questions.md` alone, whose reads and writes a test can make fail. */
const fakeMemory = () => {
  let file: string | undefined;
  const fails = { read: false, write: false };
  const memory = {
    read: () =>
      fails.read
        ? Effect.fail(broken())
        : file === undefined
          ? Effect.fail(new NotFound({ entity: "file", id: "questions.md", message: "none" }))
          : Effect.succeed(file),
    modify: <A, E>(
      _workspaceId: string,
      _path: string,
      change: (current: string | undefined) => Effect.Effect<{ content: string; result: A }, E>,
    ) =>
      Effect.gen(function* () {
        if (fails.read) return yield* Effect.fail(broken());
        const made = yield* change(file);
        if (fails.write) return yield* Effect.fail(broken());
        const before = file;
        file = made.content;
        return {
          write: {
            path: "questions.md",
            action: "write" as const,
            ...(before === undefined ? {} : { before }),
            after: made.content,
            bytes: made.content.length,
          },
          result: made.result,
          revision: memoryRevision(made.content),
        };
      }),
  };
  return { memory, fails, file: () => file };
};

const questionsOver = (memory: ReturnType<typeof fakeMemory>["memory"]) =>
  Effect.gen(function* () {
    let outbox: OutboxState = emptyOutbox;
    const kit = {
      memory,
      readOutbox: () => Effect.succeed(outbox),
      updateOutbox: <A>(_: WorkspaceId, f: (state: OutboxState) => readonly [OutboxState, A]) =>
        Effect.sync(() => {
          const [after, result] = f(outbox);
          outbox = after;
          return result;
        }),
      hub: { publish: () => Effect.void, internalEvents: () => Stream.empty },
    };
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the parts of the kit the questions use
    const questions = yield* makeMemoryQuestions(
      kit as unknown as Parameters<typeof makeMemoryQuestions>[0],
    );
    return { questions, stored: () => outbox.memoryQuestions };
  });

const ask = (question: string, id?: string) => (current: string) => {
  const made = askQuestion(
    current,
    { question, ...(id === undefined ? {} : { id }) },
    "2026-12-13",
  );
  return made.ok
    ? Effect.succeed({ content: made.content, result: made })
    : Effect.fail(new Error(made.problem));
};
const close = (id: string) => (current: string) => {
  const made = closeQuestion(current, { id, answer: "Settled.", how: "decided" }, "2026-12-13");
  return made.ok
    ? Effect.succeed({ content: made.content, result: made })
    : Effect.fail(new Error(made.problem));
};

describe("a questions.md that can't be written or read", () => {
  const workspaceId = "ws-1" as WorkspaceId;

  it.effect("fails no ask, close or reopen, keeps the change in the store, and catches up", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fake = fakeMemory();
        const { questions, stored } = yield* questionsOver(fake.memory);
        yield* questions.modify(workspaceId, ask("Which installer ships?"));
        const written = fake.file();

        fake.fails.write = true;
        const asked = yield* questions.modify(workspaceId, ask("Who signs the build?"));
        expect(asked.write).toBeUndefined();
        expect(asked.result).toMatchObject({ ok: true, id: "Q2" });
        yield* questions.modify(workspaceId, close("Q1"));
        expect(
          (yield* questions.modify(workspaceId, ask("Still MSI?", "Q1"))).result,
        ).toMatchObject({ reopened: true });
        expect(fake.file()).toBe(written);
        expect(
          storedQuestionList(stored()!)
            .map((each) => [each.id, each.open])
            .toSorted(),
        ).toEqual([
          ["Q1", true],
          ["Q2", true],
        ]);
        // The file behind is read back without undoing anything, and written once it can be.
        expect((yield* questions.list(workspaceId)).map((each) => each.text).toSorted()).toEqual([
          "Still MSI?",
          "Who signs the build?",
        ]);
        fake.fails.write = false;
        expect(yield* questions.settle(workspaceId)).toBe(true);
        expect(byId(fake.file()!)).toMatchObject({
          Q1: { open: true, text: "Still MSI?" },
          Q2: { open: true },
        });
        expect(yield* questions.settle(workspaceId)).toBe(false);
      }),
    ),
  );

  it.effect(
    "changes the store alone when the file can't be read, but never a file it can't see",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fake = fakeMemory();
          const { questions, stored } = yield* questionsOver(fake.memory);
          fake.fails.read = true;
          // Before the store, the file is the only record: nothing is changed over it unread.
          yield* Effect.flip(questions.modify(workspaceId, ask("Which installer ships?")));
          expect(stored()).toBeUndefined();

          fake.fails.read = false;
          yield* questions.modify(workspaceId, ask("Which installer ships?"));
          fake.fails.read = true;
          yield* questions.modify(workspaceId, close("Q1"));
          expect(stored()?.view).toBe(QUESTIONS_VIEW_STALE);
          expect(byId(fake.file()!).Q1).toMatchObject({ open: true });
          expect((yield* questions.list(workspaceId)).map((each) => each.open)).toEqual([false]);

          fake.fails.read = false;
          expect(yield* questions.settle(workspaceId)).toBe(true);
          expect(byId(fake.file()!).Q1).toMatchObject({ open: false, closedAs: "decided" });
        }),
      ),
  );
});
