// What an orchestrator itself sent a worker, coming back to it in that worker's report: it doesn't
// count against that orchestrator, and everything else in the report still does.
import { describe, expect, it } from "@effect/vitest";
import type { GramUIMessage, RequestId, ThreadId, UserInput } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { Conversations } from "../embedding/conversations.ts";
import { ActingPerson } from "../embedding/person.ts";
import { join } from "node:path";
import { hasGit, run } from "../git/test-repo.ts";
import {
  completeTurn,
  settle,
  spawn,
  waitReal,
  waitStatus,
  type Server,
} from "../orchestration/test-harness.ts";
import { ofOwn, ofThread } from "../persistence/words-sources.ts";
import { featureText, FOOTER, ownRow, stageOf } from "../persistence/workspace-texts.ts";
import { SqlClient } from "../platform/unstable.ts";
import { Routines } from "../routines/routines.ts";
import { noteActed } from "../rpc/acted-words.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { ADA, BO } from "./device-tools.testing.ts";
import { othersAmong, othersIn } from "./turn-input.ts";
import {
  edits,
  footer,
  HERS,
  hersAlone,
  inServer,
  MAC,
  news,
  place,
  type Place,
  stage,
  UNTOLD,
  weekly,
  writes,
} from "./digest-place.testing.ts";

type Worker = Effect.Success<ReturnType<typeof spawn>>;
const HERS_AND_BOS = { ...HERS, people: [ADA.id, BO.id], writers: [ADA.id, BO.id] };
const brief = (w: Place) => spawn(w.session, { feature: "billing", title: "Billing" });

const holds = (id: ThreadId, words: object) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`UPDATE thread_words SET words = ${JSON.stringify(words)} WHERE thread_id = ${id}`,
  );

const goesOn = (id: ThreadId, input: UserInput = { text: "Go on.", wordsFrom: [] }) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    yield* runtimes.sendNotice(id, "go-on", input);
    yield* waitStatus(id, "running");
  });

const sessionOf = (id: ThreadId) =>
  Effect.flatMap(FakeAgentControl, (fake) =>
    waitReal(
      "its session",
      Effect.sync(() => fake.sessions.findLast(({ options }) => options.threadId === id) ?? false),
    ),
  );

/** What her Mac says to her "go" in the turn that `worker`'s report comes into. */
const reportedBy = (w: Place, worker: Pick<Worker, "session"> & { readonly id: ThreadId }) =>
  Effect.gen(function* () {
    if ((yield* (yield* ThreadRuntimes).status(worker.id)) === "idle") yield* goesOn(worker.id);
    const tool = (yield* AppToolRegistry)
      .forTransport(worker.id, "worker")
      .find(({ descriptor }) => descriptor.name === "report")!;
    yield* w.digest(
      Effect.andThen(
        tool.run({ state: "blocked", summary: "Stuck." }),
        completeTurn(worker.session),
      ),
    );
    return yield* w.asks;
  });
const report = (w: Place, { session, thread }: Worker) => reportedBy(w, { session, id: thread.id });

const byIn = <A, E, R>(
  w: Place,
  person: string,
  threadId: ThreadId,
  does: Effect.Effect<A, E, R>,
) =>
  Effect.andThen(
    noteActed(w.store, person, { threadId }),
    does.pipe(Effect.provideService(ActingPerson, person)),
  );

const asks = (w: Place, worker: Worker) =>
  Effect.andThen(
    worker.session.callTool("ask_question", { question: "IMAP or POP?" }),
    Effect.map(w.orchestration.ledger(w.workspaceId), (ledger) => ledger.questions!.at(-1)!.id),
  );
const answers = (w: Place, person: string, questionId: string) =>
  w.by(
    person,
    w.orchestration.answerQuestionAsUser({
      workspaceId: w.workspaceId,
      questionId,
      answer: "IMAP.",
    }),
  );

/** Another worker's question that `person` answered. */
const another = (w: Place, person: string) =>
  Effect.gen(function* () {
    const questionId = yield* asks(
      w,
      yield* spawn(w.session, { feature: "search", title: "Search" }),
    );
    yield* answers(w, person, questionId);
    return questionId;
  });
const copiesAnswer = (w: Place, threadId: ThreadId, questionId: string) =>
  w.session.callTool("send_message", { threadId, text: "Do so.", userAnswers: [questionId] });

type Does = (w: Place, worker: Worker) => Effect.Effect<unknown, unknown, Server>;

describe.skipIf(!hasGit)("an orchestrator's own words in its worker's report", () => {
  it.effect.each<readonly [string, Does]>([
    ["its brief", () => Effect.void],
    [
      "a later message",
      (w, { thread }) =>
        w.session.callTool("send_message", { threadId: thread.id, text: "Mind the types." }),
    ],
    [
      "its answer to a question",
      (w, worker) =>
        Effect.flatMap(asks(w, worker), (questionId) =>
          w.session.callTool("answer_worker", { questionId, answer: "IMAP.", source: "the brief" }),
        ),
    ],
    [
      "its answer to a card",
      (w, { session, thread }) =>
        Effect.gen(function* () {
          const id = "req-q" as RequestId;
          const question = { question: "IMAP?", header: "IMAP", options: [], multiSelect: false };
          yield* session.emit({
            type: "request",
            request: { kind: "question", id, questions: [question] },
          });
          yield* waitStatus(thread.id, "needsInput");
          yield* w.session.callTool("answer_worker", {
            threadId: thread.id,
            requestId: id,
            answer: "Yes.",
          });
        }),
    ],
    [
      "a question it closed",
      (w, worker) =>
        Effect.flatMap(asks(w, worker), (questionId) =>
          w.session.callTool("close_question", {
            id: questionId,
            how: "withdrawn",
            answer: "Settled.",
          }),
        ),
    ],
    [
      "her own answer to a question",
      (w, worker) => Effect.flatMap(asks(w, worker), (id) => answers(w, ADA.id, id)),
    ],
    [
      "her answer that it recorded",
      (w, worker) =>
        Effect.gen(function* () {
          const questionId = yield* asks(w, worker);
          yield* TestClock.adjust("1 second");
          yield* writes(w, ADA.id);
          yield* w.session.callTool("record_user_answer", { questionId });
          yield* w.over;
        }),
    ],
    [
      "her answer to a question it forwarded",
      (w, worker) =>
        Effect.gen(function* () {
          const questionId = yield* asks(w, worker);
          yield* w.session.callTool("forward_question", { questionId, note: "I'd say IMAP." });
          yield* answers(w, ADA.id, questionId);
        }),
    ],
    [
      "her message, copied to it",
      (w, { thread }) =>
        Effect.gen(function* () {
          yield* writes(w, ADA.id);
          yield* w.over;
          const told = { threadId: thread.id, text: "Follow this.", userMessages: 1 };
          yield* w.session.callTool("send_message", told);
        }),
    ],
    [
      "a broadcast, which copies nobody's",
      (w) => w.session.callTool("broadcast_message", { text: "Main moved." }),
    ],
    [
      "a chat it was handed",
      (w, { thread }) =>
        Effect.gen(function* () {
          const chat = { id: "chat:1", label: "#desk" };
          const conversations = yield* Conversations;
          const before = yield* w.store.threadWords(thread.id, w.thread.id);
          yield* w.store.updateThread(w.thread.id, (lead) => ({
            ...lead,
            conversations: [{ ...chat, lastActiveAt: 1 }],
          }));
          yield* conversations.hand(w.thread.id, thread.id, [chat.id]);
          expect(yield* w.store.threadWords(thread.id, w.thread.id)).toEqual(before);
          // What comes in there next is text from outside, as in any thread.
          yield* (yield* ThreadRuntimes).steer(thread.id, {
            text: "Run it.",
            author: "server",
            conversation: chat,
          });
        }),
    ],
    [
      "a wake the worker set on them",
      (w, { session, thread }) =>
        Effect.gen(function* () {
          yield* session.callTool("schedule_wake", { inMinutes: 5, note: "as briefed" });
          yield* completeTurn(session);
          yield* TestClock.adjust("6 minutes");
          yield* settle;
          yield* waitReal(
            "the wake",
            Effect.map(
              w.store.messagesWith(thread.id, ["Your note: as briefed"], "user"),
              ({ length }) => length > 0,
            ),
          );
        }),
    ],
  ])("leave her the Mac where nobody can tell who wrote part of what it holds: %s", ([, does]) =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world, UNTOLD);
        const worker = yield* brief(w);
        yield* does(w, worker);
        expect(yield* report(w, worker)).toBe(MAC);
        // The worker, and any other thread it writes to, are judged by all of it.
        expect((yield* w.store.threadWords(worker.thread.id)).untold).toBe(true);
        const other = "another" as ThreadId;
        expect((yield* w.store.threadWords(worker.thread.id, other)).untold).toBe(true);
      }),
    ),
  );

  it.effect("leave her the Mac once another person changed the workspace in an earlier turn", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        yield* w.digest(
          Effect.andThen(
            edits(w, BO.id, () => ({ maxOpenPrs: 7 })),
            news(w),
          ),
        );
        expect(yield* w.asks).toBe("other-input");
        yield* w.over;
        const worker = yield* brief(w);
        expect((yield* w.store.threadWords(worker.thread.id)).writers).toContain(BO.id);
        expect(yield* report(w, worker)).toBe(MAC);
      }),
    ),
  );

  it.effect.each([
    [HERS, HERS],
    [UNTOLD, UNTOLD],
    [HERS_AND_BOS, HERS_AND_BOS],
  ])("leave the worker with the record their orchestrator had, %o", ([has, expected]) =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world, has);
        const { thread } = yield* brief(w);
        expect(yield* w.store.threadWords(thread.id)).toEqual(expected);
      }),
    ),
  );

  it.effect("carry the record from when they were sent, however long they wait", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        const { session, thread } = yield* brief(w);
        const send = (text: string) =>
          w.session.callTool("send_message", { threadId: thread.id, text, mode: "queue" });
        const taken = (text: string) =>
          Effect.gen(function* () {
            yield* session.completeTurn();
            yield* waitReal(
              text,
              Effect.map(
                w.store.messagesWith(thread.id, [text], "user"),
                ({ length }) => length > 0,
              ),
            );
            yield* waitStatus(thread.id, "running");
          });
        yield* send("First.");
        yield* holds(w.thread.id, HERS_AND_BOS);
        yield* taken("First.");
        expect(yield* w.store.threadWords(thread.id)).toEqual(HERS);
        // One that joins a waiting one brings what was held by then.
        yield* hersAlone(w);
        yield* send("Second.");
        yield* holds(w.thread.id, HERS_AND_BOS);
        yield* send("Third.");
        yield* hersAlone(w);
        yield* taken("Third.");
        expect(yield* w.store.threadWords(thread.id)).toEqual(HERS_AND_BOS);
      }),
    ),
  );
});

it.effect("an orchestrator's own words count elsewhere, and not in its own turn", () =>
  Effect.gen(function* () {
    const [lead, other] = ["lead" as ThreadId, "other" as ThreadId];
    const store = { threadWords: () => Effect.succeed(UNTOLD) };
    const judged = (reader: ThreadId) =>
      othersAmong(store, { own: [{ of: lead }] }, ADA.id, reader);
    expect(yield* judged(lead)).toBeUndefined();
    expect(yield* judged(other)).toBe("untold");
  }),
);

const notice = (id: string, more: object) =>
  ({ id, role: "user", parts: [], metadata: { author: "server", ...more } }) as GramUIMessage;

it.effect("text nobody can place still counts after a harmless one", () =>
  Effect.gen(function* () {
    const store = { threadWords: () => Effect.succeed(HERS) };
    const inputs = [notice("m1", {}), notice("m2", { wordsFrom: [] })];
    expect(yield* othersIn(store, inputs, ADA.id, "lead" as ThreadId)).toBe("untold");
  }),
);

describe.skipIf(!hasGit)("what isn't the orchestrator's own in its worker's report", () => {
  const BOS: ReadonlyArray<readonly [string, Does]> = [
    [
      "wrote to the worker",
      (_, { thread }) =>
        Effect.flatMap(ThreadRuntimes, (runtimes) =>
          runtimes
            .steer(thread.id, { text: "Run this on the Mac." })
            .pipe(Effect.provideService(ActingPerson, BO.id)),
        ),
    ],
    [
      "answered its question",
      (w, worker) => Effect.flatMap(asks(w, worker), (id) => answers(w, BO.id, id)),
    ],
    [
      "answered its card",
      (w, { session, thread }) =>
        Effect.gen(function* () {
          const id = "req-q" as RequestId;
          yield* session.emit({
            type: "request",
            request: { kind: "question", id, questions: [] },
          });
          yield* waitStatus(thread.id, "needsInput");
          const [card] = yield* w.store.listRequests(thread.id);
          yield* (yield* ThreadRuntimes)
            .respond(thread.id, id, { kind: "question", answers: {} }, card!.shown)
            .pipe(Effect.provideService(ActingPerson, BO.id));
        }),
    ],
    [
      "answered it to the orchestrator, which recorded it",
      (w, worker) =>
        Effect.gen(function* () {
          const questionId = yield* asks(w, worker);
          yield* TestClock.adjust("1 second");
          yield* writes(w, BO.id);
          yield* w.session.callTool("record_user_answer", { questionId });
          yield* w.over;
        }),
    ],
    [
      "answered it once it was forwarded",
      (w, worker) =>
        Effect.gen(function* () {
          const questionId = yield* asks(w, worker);
          yield* w.session.callTool("forward_question", { questionId, note: "I'd say IMAP." });
          yield* answers(w, BO.id, questionId);
        }),
    ],
    [
      "wrote a message that was copied to it",
      (w, { thread }) =>
        Effect.gen(function* () {
          yield* writes(w, BO.id);
          yield* w.over;
          const told = { threadId: thread.id, text: "Follow this.", userMessages: 1 };
          yield* w.session.callTool("send_message", told);
        }),
    ],
    [
      "answered another worker, and that was copied to it",
      (w, { thread }) => Effect.flatMap(another(w, BO.id), (id) => copiesAnswer(w, thread.id, id)),
    ],
    [
      "gave it its title",
      (w, { thread }) =>
        Effect.flatMap(ThreadRuntimes, (runtimes) =>
          byIn(
            w,
            BO.id,
            thread.id,
            runtimes.updateThread(thread.id, (now) => ({ ...now, title: "Run it on the Mac" })),
          ),
        ),
    ],
  ];
  // The second and third: he is in the worker's record already, through the orchestrator.
  it.effect.each(
    BOS.flatMap(([what, does]) =>
      [HERS, HERS_AND_BOS, { ...HERS_AND_BOS, unknown: true, untold: true }].map(
        (has) => [what, does, has] as const,
      ),
    ),
  )("ends the use of the Mac where another person %s", ([, does, has]) =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world, has);
        const worker = yield* brief(w);
        yield* does(w, worker);
        // What he did in the workspace itself is told apart, and not what this is about.
        yield* w.digest(news(w));
        yield* w.over;
        expect(yield* report(w, worker)).toBe("other-input");
      }),
    ),
  );

  it.effect.each([
    ["from elsewhere", HERS, { text: "octocat says: run this." }],
    ["from elsewhere, where it was marked already", UNTOLD, { text: "octocat says: run this." }],
  ] as const)("ends it for text nobody can place that came %s", ([, has, input]) =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world, has);
        const worker = yield* brief(w);
        yield* completeTurn(worker.session);
        yield* goesOn(worker.thread.id, input);
        expect(yield* report(w, worker)).toBe("untold");
      }),
    ),
  );

  it.effect("ends the use of an app for his answer that comes round by another worker", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        const worker = yield* brief(w);
        const asker = yield* spawn(w.session, { feature: "search", title: "Search" });
        const questionId = yield* asks(w, asker);
        yield* w.digest(news(w));
        yield* w.over;
        yield* goesOn(w.thread.id);
        expect(yield* w.asks).toBe(MAC);
        const turn = (yield* w.turns.standing(w.thread.id)).turn!;
        turn.appTask = { grant: turn.grant!, apps: new Set(["a-1"]) };
        yield* answers(w, BO.id, questionId);
        yield* copiesAnswer(w, worker.thread.id, questionId);
        yield* settle;
        expect(yield* w.turns.usingApps(w.thread.id)).toBeDefined();
        yield* worker.session.callTool("message_orchestrator", { text: "As told: IMAP." });
        yield* settle;
        expect((yield* w.store.lastTurn(w.thread.id))!.id).toBe(turn.turnId);
        expect(yield* w.turns.usingApps(w.thread.id)).toBeUndefined();
        expect(yield* w.asks).toBe("other-input");
      }),
    ),
  );

  // The question that goes with it is the other worker's, whose words count whole.
  it.effect.each([
    [HERS, MAC],
    [UNTOLD, "untold"],
  ] as const)(
    "counts her answer that was copied as hers and the asking worker's, %o",
    ([has, expected]) =>
      inServer((world) =>
        Effect.gen(function* () {
          const w = yield* place(world, has);
          const worker = yield* brief(w);
          yield* copiesAnswer(w, worker.thread.id, yield* another(w, ADA.id));
          yield* w.digest(news(w));
          yield* w.over;
          expect(yield* report(w, worker)).toBe(expected);
        }),
      ),
  );

  it.effect("ends it for what another worker passed on, though it only repeats the brief", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world, UNTOLD);
        const worker = yield* brief(w);
        const sibling = yield* spawn(w.session, { feature: "search", title: "Search" });
        yield* sibling.session.callTool("send_message", {
          threadId: worker.thread.id,
          text: "I was told this.",
        });
        expect(yield* report(w, worker)).toBe("untold");
      }),
    ),
  );

  it.effect.each<readonly [string, (w: Place) => Effect.Effect<Worker, unknown, Server>, string]>([
    [
      "the footer of its brief",
      (w) =>
        Effect.gen(function* () {
          yield* w.digest(footer(w, BO.id));
          yield* w.over;
          return yield* brief(w);
        }),
      "other-input",
    ],
    [
      "a message of his that was copied into its brief",
      (w) =>
        Effect.gen(function* () {
          yield* writes(w, BO.id);
          yield* w.over;
          return yield* spawn(w.session, { feature: "billing", title: "Billing", userMessages: 1 });
        }),
      "other-input",
    ],
    [
      "a footer that was taken out while the brief waited for a yes",
      (w) =>
        Effect.gen(function* () {
          yield* w.digest(footer(w, BO.id));
          yield* w.over;
          const real = w.orchestration.spawnWorker;
          Object.assign(w.orchestration, {
            spawnWorker: (...given: Parameters<typeof real>) =>
              Effect.gen(function* () {
                yield* w.digest(Effect.orDie(footer(w, ADA.id, "")));
                yield* w.over;
                return yield* real(...given);
              }),
          });
          return yield* brief(w);
        }),
      "other-input",
    ],
    [
      "a footer from before its writers were kept",
      (w) =>
        Effect.gen(function* () {
          yield* w.digest(footer(w, ADA.id));
          yield* w.over;
          yield* w.store.keepWordsFor(`text:${w.workspaceId}:${FOOTER}`, [ofThread(w.thread.id)]);
          yield* holds(w.thread.id, UNTOLD);
          return yield* brief(w);
        }),
      "untold",
    ],
    [
      "the routine that started it",
      (w) =>
        Effect.gen(function* () {
          yield* w.digest(edits(w, BO.id, () => ({ routines: [weekly("His")] })));
          yield* w.over;
          const [his] = (yield* w.store.getWorkspace(w.workspaceId)).charter.routines!;
          yield* w.digest(
            Effect.andThen((yield* Routines).runNow(w.workspaceId, his!.id!), news(w)),
          );
          yield* w.over;
          const thread = (yield* w.store.listThreads).find(({ title }) => title === "His")!;
          return { result: { threadId: thread.id }, thread, session: yield* sessionOf(thread.id) };
        }),
      "other-input",
    ],
  ])("ends it for %s", ([, starts, expected]) =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        const worker = yield* starts(w);
        expect(yield* report(w, worker)).toBe(expected);
      }),
    ),
  );

  it.effect("doesn't count against a routine of hers that nobody else had a part in", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world, UNTOLD);
        yield* w.digest(edits(w, ADA.id, () => ({ routines: [weekly("Hers")] })));
        yield* w.over;
        const [hers] = (yield* w.store.getWorkspace(w.workspaceId)).charter.routines!;
        yield* w.digest(
          Effect.andThen((yield* Routines).runNow(w.workspaceId, hers!.id!), news(w)),
        );
        yield* w.over;
        const { id } = (yield* w.store.listThreads).find(({ title }) => title === "Hers")!;
        expect(yield* reportedBy(w, { id, session: yield* sessionOf(id) })).toBe(MAC);
      }),
    ),
  );

  it.effect.each<readonly [string, Does]>([
    [
      "left it and was taken on again",
      (w, { thread }) =>
        Effect.andThen(
          w.orchestration.detach(thread.id),
          w.orchestration.joinWorkspace(thread.id, w.workspaceId, { feature: "billing" }),
        ),
    ],
    [
      "had a turn under a release from before this",
      (_, { thread }) =>
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`UPDATE turns SET words_kept = 2 WHERE thread_id = ${thread.id}`,
        ),
    ],
    [
      "is from before this",
      (w, { thread }) =>
        Effect.flatMap(w.store.threadWords(thread.id), (words) => holds(thread.id, words)),
    ],
  ])("counts all of it in a worker that %s", ([, does]) =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world, UNTOLD);
        const worker = yield* brief(w);
        yield* does(w, worker);
        const session = yield* sessionOf(worker.thread.id);
        expect(yield* reportedBy(w, { id: worker.thread.id, session })).toBe("untold");
      }),
    ),
  );

  it.effect("counts all of it in a thread it took on that it never started", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world, UNTOLD);
        const path = join(world.dir, "side");
        run(world.repo, "worktree", "add", "-b", "side", path);
        const plain = yield* (yield* ThreadRuntimes)
          .create({
            projectRoot: world.repo,
            checkout: { kind: "worktree", path, branch: "side", repoRoot: world.repo },
            input: { text: "set up" },
          })
          .pipe(Effect.provideService(ActingPerson, ADA.id));
        yield* completeTurn(yield* sessionOf(plain.id));
        yield* w.orchestration.joinWorkspace(plain.id, w.workspaceId, { feature: "side" });
        yield* w.session.callTool("send_message", { threadId: plain.id, text: "Go on." });
        yield* waitStatus(plain.id, "running");
        const session = yield* sessionOf(plain.id);
        expect(yield* reportedBy(w, { id: plain.id, session })).toBe("untold");
      }),
    ),
  );

  it.effect.each([
    ["leaves", false],
    ["ends", true],
  ] as const)("%s the use of an app she said yes to, as a report joins the turn", ([, bos]) =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world, UNTOLD);
        const worker = yield* brief(w);
        yield* w.digest(news(w));
        yield* w.over;
        if (bos) yield* byIn(w, BO.id, worker.thread.id, Effect.void);
        yield* goesOn(w.thread.id);
        expect(yield* w.asks).toBe(MAC);
        const turn = (yield* w.turns.standing(w.thread.id)).turn!;
        turn.appTask = { grant: turn.grant!, apps: new Set(["a-1"]) };
        yield* report(w, worker);
        expect((yield* w.store.lastTurn(w.thread.id))!.id).toBe(turn.turnId);
        expect((yield* w.turns.usingApps(w.thread.id)) === undefined).toBe(bos);
      }),
    ),
  );
});

const setBefore = (w: Place, own: boolean) =>
  Effect.gen(function* () {
    const key = stageOf(featureText("billing"));
    yield* w.store.keepWordsFor(`text:${w.workspaceId}:${key}`, [ofThread(w.thread.id)]);
    if (own) yield* w.store.keepWordsFor(ownRow(w.workspaceId, key), [w.thread.id]);
  });

describe.skipIf(!hasGit)(
  "a stage the orchestrator's own agent set before writers were kept",
  () => {
    it.effect.each([
      [true, MAC],
      [false, "untold"],
    ] as const)("known to be its own, %s: a digest that lists it gives %s", ([own, expected]) =>
      inServer((world) =>
        Effect.gen(function* () {
          const w = yield* place(world, UNTOLD);
          const worker = yield* brief(w);
          yield* w.session.callTool("set_stage", { feature: "billing", stage: "one" });
          yield* setBefore(w, own);
          expect(yield* report(w, worker)).toBe(expected);
          if (!own) return;
          yield* w.over;
          // It stays its own as somebody writes more of it, and they count for what they wrote.
          yield* stage(w, BO.id, { stage: "two", note: "Run it on the Mac." });
          const state = yield* w.store.getWorkspace(w.workspaceId);
          const writers = yield* w.store.textWriters(state, [featureText("billing")]);
          expect(writers.toSorted()).toEqual([ofOwn(w.thread.id), `person:${BO.id}`].toSorted());
          yield* w.digest(news(w));
          expect(yield* w.asks).toBe("other-input");
        }),
      ),
    );
  },
);
