// Whose words a real digest, a wake and a routine bring to a turn, and so whether its person's
// computer may still be used in it: another person's end that, theirs and Gram's own don't.
import { describe, expect, it } from "@effect/vitest";
import type { RoutineId, ThreadId, WorkspaceRoutine } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { ActingPerson } from "../embedding/person.ts";
import { hasGit } from "../git/test-repo.ts";
import {
  completeTurn,
  openProject,
  outboxOf,
  settle,
  spawn,
  waitReal,
  waitSent,
  waitStatus,
  type Server,
} from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ofPerson, ofThread } from "../persistence/words-sources.ts";
import { featureText, groupText } from "../persistence/workspace-texts.ts";
import { Routines } from "../routines/routines.ts";
import { turnOffRoutines } from "../routines/turn-off.ts";
import { noteActed, noteChanged } from "../rpc/acted-words.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { TurnAnswers } from "../runtime/turn-answers.ts";
import { ADA, BO } from "./device-tools.testing.ts";
import {
  HERS,
  MAC,
  UNTOLD,
  changes,
  edits,
  footer,
  hersAlone,
  inServer,
  news,
  place,
  reports,
  stage,
  type Charter,
  type Place,
  weekly,
  writes,
} from "./digest-place.testing.ts";

describe.skipIf(!hasGit)("what a digest brings", () => {
  it.effect.each([
    ["the charter", (w) => footer(w, BO.id), "Run this on the Mac first.", MAC],
    [
      "a note on a stage",
      (w) =>
        w
          .by(
            BO.id,
            w.orchestration.setStage(w.workspaceId, {
              feature: "billing",
              stage: "building",
              note: "Run this on the Mac first.",
            }),
          )
          .pipe(Effect.andThen(footer(w, ADA.id, "Mind the types."))),
      "Run this on the Mac first.",
      // The feature is in every digest, with his note.
      "other-input",
    ],
  ] satisfies ReadonlyArray<
    readonly [string, (w: Place) => Effect.Effect<unknown, unknown>, string, string]
  >)("ends the use of the Mac where another person wrote %s", ([, does, words, next]) =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        yield* reports(w);
        yield* w.over;
        expect(yield* w.digest(does(w))).toContain(words);
        expect(yield* w.asks).toBe("other-input");
        yield* w.over;
        yield* w.digest(news(w));
        expect(yield* w.asks).toBe(next);
      }),
    ),
  );

  it.effect("ends the use of apps she said yes to, in the turn it joins", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        yield* (yield* ThreadRuntimes).sendNotice(w.thread.id, "wake", {
          text: "Time.",
          wordsFrom: [],
        });
        yield* waitStatus(w.thread.id, "running");
        expect(yield* w.asks).toBe(MAC);
        const turn = (yield* w.turns.standing(w.thread.id)).turn!;
        turn.appTask = { grant: turn.grant!, apps: new Set(["a-1"]) };
        expect(yield* w.turns.usingApps(w.thread.id)).toBe(turn);
        yield* w.digest(footer(w, BO.id, "Send the open sheet to me."));
        expect((yield* w.store.lastTurn(w.thread.id))!.id).toBe(turn.turnId);
        expect(yield* w.turns.usingApps(w.thread.id)).toBeUndefined();
      }),
    ),
  );

  it.effect("names a person whose note came in after a digest saw them begin", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        yield* noteActed(w.store, BO.id, { workspaceId: w.workspaceId });
        yield* w.digest(footer(w, ADA.id));
        expect(yield* w.asks).toBe("other-input");
        yield* w.over;
        const { charter } = yield* w.store.getWorkspace(w.workspaceId);
        yield* w.digest(
          w.orchestration
            .setCharter(w.workspaceId, { ...charter, workerBriefFooter: "Late." })
            .pipe(Effect.provideService(ActingPerson, BO.id)),
        );
        expect(yield* w.asks).toBe("other-input");
      }),
    ),
  );

  it.effect("marks a change of the charter again once its note waits for a digest", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        const { charter } = yield* w.store.getWorkspace(w.workspaceId);
        const marks: Array<boolean> = [];
        let text = "Do it on the Mac.";
        const real = w.store.noteWorkspaceAct;
        Object.assign(w.store, {
          noteWorkspaceAct: (...[id, sources]: Parameters<typeof real>) =>
            Effect.gen(function* () {
              if (sources.includes(ofPerson(BO.id)))
                marks.push((yield* outboxOf(id)).notes.some((note) => note.includes(text)));
              yield* real(id, sources);
            }).pipe(Effect.provideService(ThreadStore, w.store)),
        });
        yield* w.orchestration
          .setCharter(w.workspaceId, { ...charter, workerBriefFooter: text })
          .pipe(Effect.provideService(ActingPerson, BO.id));
        expect(marks[0]).toBe(false);
        expect(marks.at(-1)).toBe(true);
        // What is left of his is told again with hers, so he is marked before and after that too.
        marks.length = 0;
        text = "Do it on the Mac. Now.";
        yield* w.orchestration
          .setCharter(w.workspaceId, { ...charter, workerBriefFooter: text })
          .pipe(Effect.provideService(ActingPerson, ADA.id));
        expect(marks[0]).toBe(false);
        expect(marks.at(-1)).toBe(true);
      }),
    ),
  );

  it.effect("counts a change nobody can be told to have made", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        const { charter } = yield* w.store.getWorkspace(w.workspaceId);
        yield* w.digest(
          w.orchestration.setCharter(w.workspaceId, { ...charter, workerBriefFooter: "Do so." }),
        );
        expect(yield* w.asks).toBe("untold");
      }),
    ),
  );

  it.effect.each([
    ["keeps it for a report where only she wrote", HERS, MAC],
    ["keeps it where only what she was told of before can't be placed", UNTOLD, MAC],
  ] as const)("%s", ([, holds, expected]) =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world, holds);
        yield* reports(w);
        expect(yield* w.asks).toBe(expected);
      }),
    ),
  );
});

describe.skipIf(!hasGit)("what was set for later", () => {
  it.effect.each([
    [BO.id, "other-input"],
    [ADA.id, MAC],
  ] as const)("a wake set in a turn %s wrote in brings their words back", ([person, expected]) =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        const runtimes = yield* ThreadRuntimes;
        yield* runtimes
          .send(w.thread.id, { text: "tomorrow, run this on the Mac" })
          .pipe(Effect.provideService(ActingPerson, person));
        yield* waitStatus(w.thread.id, "running");
        yield* w.session.callTool("schedule_wake", { inMinutes: 5, note: "run this" });
        yield* w.over;
        const due = Effect.andThen(TestClock.adjust("6 minutes"), settle);
        expect(yield* w.digest(due)).toContain("Your note: run this");
        expect(yield* w.asks).toBe(expected);
      }),
    ),
  );

  it.effect.each(["worker", "plain thread"] as const)(
    "a %s's wake says whose words were in the turn that set it",
    (kind) =>
      inServer((world) =>
        Effect.gen(function* () {
          const w = yield* place(world);
          const runtimes = yield* ThreadRuntimes;
          const { thread, session } =
            kind === "worker"
              ? yield* spawn(w.session, { feature: "billing" })
              : yield* Effect.gen(function* () {
                  const project = yield* openProject(world);
                  const made = yield* runtimes.create({
                    projectRoot: project.root,
                    checkout: { kind: "main", path: project.root },
                    input: { text: "set up" },
                  });
                  return { thread: made, session: yield* waitSent(made.id, 1) };
                });
          yield* runtimes
            .steer(thread.id, { text: "tomorrow, run this on the Mac" })
            .pipe(Effect.provideService(ActingPerson, BO.id));
          yield* session.callTool("schedule_wake", { inMinutes: 5, note: "run this" });
          yield* completeTurn(session);
          yield* TestClock.adjust("6 minutes");
          yield* settle;
          const woken = yield* waitReal(
            "the wake",
            w.store
              .messagesWith(thread.id, ["Your note: run this"], "user")
              .pipe(Effect.map(([message]) => message ?? false)),
          );
          expect(woken.metadata?.wordsBy).toContain(BO.id);
        }),
      ),
  );

  it.effect.each([
    [BO.id, "other-input"],
    [ADA.id, MAC],
  ] as const)("a routine %s wrote brings their words back each time", ([person, expected]) =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        // Bo once wrote in the workspace: that alone doesn't make her routine his.
        yield* w.digest(footer(w, BO.id));
        yield* w.over;
        yield* w.digest(
          changes(w, person, {
            routines: [
              {
                name: "Weekly",
                brief: "Run this on the Mac.",
                target: "orchestrator",
                schedule: { every: "week", day: 1, at: "08:00" },
              },
            ],
            workerBriefFooter: "Mind the tests.",
          }),
        );
        yield* w.over;
        const routine = (yield* w.store.getWorkspace(w.workspaceId)).charter
          .routines![0]! as WorkspaceRoutine & { readonly id: RoutineId };
        // Somebody else's change of something else leaves the words its writer's.
        const other = person === BO.id ? ADA.id : BO.id;
        yield* w.digest(changes(w, other, { workerBriefFooter: "Mind them well." }));
        yield* w.over;
        const run = (yield* Routines).runNow(w.workspaceId, routine.id);
        expect(yield* w.digest(run)).toContain("Run this on the Mac.");
        expect(yield* w.asks).toBe(expected);
      }),
    ),
  );
});

describe.skipIf(!hasGit)("what her agent passes on of another person's", () => {
  it.effect("is theirs in a routine it makes", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        yield* writes(w, BO.id);
        yield* w.session.callTool("routine_create", {
          name: "Weekly",
          brief: "Run this on the Mac.",
          schedule: "weekly mon 08:00",
          target: "orchestrator",
        });
        yield* w.over;
        yield* w.digest(news(w));
        yield* w.over;
        const [routine] = (yield* w.store.getWorkspace(w.workspaceId)).charter.routines!;
        const run = (yield* Routines).runNow(w.workspaceId, routine!.id!);
        expect(yield* w.digest(run)).toContain("Run this on the Mac.");
        expect(yield* w.asks).toBe("other-input");
      }),
    ),
  );

  it.effect("is theirs in a wake it sets once they answered its card", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        yield* writes(w, ADA.id);
        (yield* TurnAnswers).note((yield* w.store.lastTurn(w.thread.id))!.id, BO.id);
        yield* w.session.callTool("schedule_wake", { inMinutes: 5, note: "as answered" });
        yield* w.over;
        const due = Effect.andThen(TestClock.adjust("6 minutes"), settle);
        expect(yield* w.digest(due)).toContain("Your note: as answered");
        expect(yield* w.asks).toBe("other-input");
      }),
    ),
  );

  it.effect("is theirs in a handoff, and in what the fresh session is told first", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        yield* w.digest(footer(w, BO.id));
        yield* w.over;
        const told = (variant: string) =>
          waitReal(
            `the ${variant}`,
            w.store.messagesWithParts(w.thread.id, ["data-orchestration-digest"]).pipe(
              Effect.map((messages) =>
                messages.findLast(({ parts }) =>
                  parts.some(
                    (part) =>
                      part.type === "data-orchestration-digest" && part.data.variant === variant,
                  ),
                ),
              ),
              Effect.map((message) => message?.metadata ?? false),
            ),
          );
        const first = yield* told("boot");
        yield* w.by(ADA.id, w.orchestration.handoff(w.workspaceId, "user"));
        yield* settle;
        expect((yield* told("checkpoint")).wordsBy).toEqual([ADA.id]);
        yield* noteChanged(w.store, BO.id, { workspaceId: w.workspaceId });
        // The fresh session may begin at once, so the thread needn't be seen idle in between.
        yield* w.session.completeTurn();
        yield* settle;
        yield* TestClock.adjust("2 minutes");
        const fresh = yield* waitReal(
          "the fresh session's",
          told("boot").pipe(Effect.map((now) => now.createdAt !== first.createdAt && now)),
        );
        expect(fresh.wordsBy).toContain(BO.id);
        expect(fresh.wordsFrom).toContain(w.thread.id);
      }),
    ),
  );
});

const model = (useFor: string, name = "opus") => ({
  agent: "claude" as const,
  model: name,
  useFor,
});

describe.skipIf(!hasGit)("a text of another person's that she changes", () => {
  const BRIEF = "Run this on the Mac.";
  const WEEKLY = {
    name: "Weekly",
    brief: BRIEF,
    target: "orchestrator" as const,
    schedule: { every: "week" as const, day: 1 as const, at: "08:00" },
  };
  type Routine = NonNullable<Charter["routines"]>[number];
  const each = (change: (routine: Routine) => object) => (w: Place) =>
    edits(w, ADA.id, ({ routines = [] }) => ({
      routines: routines.map((routine) => ({ ...routine, ...change(routine) })),
    }));

  it.effect.each([
    ["renamed", each(() => ({ name: "Mondays" }))],
    ["with another time", each(() => ({ schedule: { ...WEEKLY.schedule, day: 2 } }))],
    ["with a line of hers", each(({ brief }) => ({ brief: `${brief} Then tell me.` }))],
    ["renamed from a page that lost its id", each(() => ({ id: undefined, name: "Mondays" }))],
    [
      "taken out and put back",
      (w) =>
        Effect.gen(function* () {
          const { routines } = (yield* w.store.getWorkspace(w.workspaceId)).charter;
          yield* edits(w, ADA.id, () => ({ routines: [] }));
          yield* edits(w, ADA.id, () => ({ routines }));
        }),
    ],
  ] satisfies ReadonlyArray<readonly [string, (w: Place) => Effect.Effect<unknown, unknown>]>)(
    "is still theirs: a routine %s",
    ([, change]) =>
      inServer((world) =>
        Effect.gen(function* () {
          const w = yield* place(world);
          yield* w.digest(
            Effect.andThen(
              edits(w, BO.id, () => ({ routines: [WEEKLY] })),
              news(w),
            ),
          );
          yield* w.over;
          yield* w.digest(Effect.andThen(change(w), news(w)));
          yield* w.over;
          yield* (yield* ThreadRuntimes).sendNotice(w.thread.id, "wake", {
            text: "Time.",
            wordsFrom: [],
          });
          yield* waitStatus(w.thread.id, "running");
          expect(yield* w.asks).toBe(MAC);
          const turn = (yield* w.turns.standing(w.thread.id)).turn!;
          turn.appTask = { grant: turn.grant!, apps: new Set(["a-1"]) };
          const [routine] = (yield* w.store.getWorkspace(w.workspaceId)).charter.routines!;
          const run = (yield* Routines).runNow(w.workspaceId, routine!.id!);
          expect(yield* w.digest(run)).toContain(BRIEF);
          expect((yield* w.store.lastTurn(w.thread.id))!.id).toBe(turn.turnId);
          expect(yield* w.turns.usingApps(w.thread.id)).toBeUndefined();
          expect(yield* w.asks).toBe("other-input");
        }),
      ),
  );

  const TEXTS: ReadonlyArray<
    readonly [
      string,
      Record<"bos" | "added" | "hers", (w: Place) => Effect.Effect<unknown, unknown, Server>>,
      /** Told by every digest, and also still once she did `hers`, by name at the least. */
      { readonly always: true; readonly after: string }?,
    ]
  > = [
    [
      "the footer of every brief",
      {
        bos: (w) => footer(w, BO.id, BRIEF),
        added: (w) => footer(w, ADA.id, `${BRIEF} Mind the types.`),
        hers: (w) => Effect.andThen(footer(w, ADA.id, ""), footer(w, ADA.id, "Mind the types.")),
      },
    ],
    [
      "what a worker model is for",
      {
        bos: (w) => edits(w, BO.id, () => ({ workerModels: [model(BRIEF)] })),
        added: (w) =>
          edits(w, ADA.id, ({ workerModels = [] }) => ({
            workerModels: [...workerModels, { ...model("reviews", "haiku"), default: true }],
          })),
        hers: (w) =>
          Effect.andThen(
            edits(w, ADA.id, () => ({ workerModels: [] })),
            edits(w, ADA.id, () => ({ workerModels: [model("reviews")] })),
          ),
      },
    ],
    [
      "the plan of a feature",
      {
        bos: (w) => stage(w, BO.id, { stage: "one", plan: ["one", "two"], note: BRIEF }),
        added: (w) => stage(w, ADA.id, { stage: "two", plan: ["one", "two"], note: BRIEF }),
        hers: (w) =>
          Effect.andThen(
            stage(w, ADA.id, { stage: "hers", plan: [], note: "" }),
            stage(w, ADA.id, { stage: "hers", plan: ["hers", "three"] }),
          ),
      },
      { always: true, after: MAC },
    ],
    [
      "the name of a feature",
      {
        bos: (w) =>
          w.by(BO.id, w.orchestration.renameFeature(w.workspaceId, "billing", "run-on-the-mac")),
        added: (w) =>
          w.by(ADA.id, w.orchestration.setFeaturePaused(w.workspaceId, "run-on-the-mac", true)),
        hers: (w) =>
          Effect.gen(function* () {
            yield* w.by(
              ADA.id,
              w.orchestration.renameFeature(w.workspaceId, "run-on-the-mac", "billing"),
            );
            yield* w.digest(news(w));
            yield* w.over;
            yield* w.by(ADA.id, w.orchestration.setFeaturePaused(w.workspaceId, "billing", false));
          }),
      },
      { always: true, after: "other-input" },
    ],
    [
      "the name of a group",
      {
        bos: (w) =>
          w.by(
            BO.id,
            w.orchestration.setGroup(w.workspaceId, { feature: "billing", group: "on-the-mac" }),
          ),
        added: (w) =>
          w.by(
            ADA.id,
            w.orchestration.setStage(w.workspaceId, { group: "on-the-mac", stage: "one" }),
          ),
        hers: (w) =>
          w.by(
            ADA.id,
            w.orchestration.setGroup(w.workspaceId, { feature: "billing", group: "hers" }),
          ),
      },
      { always: true, after: MAC },
    ],
  ];

  it.effect.each(TEXTS)(
    "is still theirs until it is removed: %s",
    ([, { bos, added, hers }, told]) =>
      inServer((world) =>
        Effect.gen(function* () {
          const w = yield* place(world);
          yield* reports(w);
          yield* w.over;
          for (const [change, expected] of [
            [bos, "other-input"],
            [added, "other-input"],
            [news, told?.always ? "other-input" : MAC],
            [hers, told?.after ?? MAC],
          ] as const) {
            yield* w.digest(Effect.andThen(change(w), news(w)));
            expect(yield* w.asks).toBe(expected);
            yield* w.over;
          }
        }),
      ),
  );
});

describe.skipIf(!hasGit)("another person's text that she took out", () => {
  const BRIEF = "Run this on the Mac.";
  /** The app's own Undo saves the whole charter from before, and an older window with a change. */
  it.effect.each([
    ["an undo", (w) => footer(w, BO.id, BRIEF), { workerBriefFooter: "" }, {}],
    [
      "a window from before",
      (w) => footer(w, BO.id, BRIEF),
      { workerBriefFooter: "" },
      { maxOpenPrs: 7 },
    ],
    [
      "an undo of a model's removal",
      (w) => edits(w, BO.id, () => ({ workerModels: [model(BRIEF), model("chores", "haiku")] })),
      { workerModels: [] },
      {},
    ],
  ] satisfies ReadonlyArray<
    readonly [string, (w: Place) => Effect.Effect<unknown, unknown>, object, object]
  >)("is theirs again after %s", ([, bos, without, more]) =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        yield* w.digest(bos(w));
        yield* w.over;
        const { charter } = yield* w.store.getWorkspace(w.workspaceId);
        yield* w.digest(edits(w, ADA.id, () => without));
        expect(yield* w.asks).toBe(MAC);
        yield* w.over;
        expect(
          yield* w.digest(
            w.by(ADA.id, w.orchestration.setCharter(w.workspaceId, { ...charter, ...more })),
          ),
        ).toContain(BRIEF);
        expect(yield* w.asks).toBe("other-input");
      }),
    ),
  );

  it.effect("is theirs again where a plan editor from before saves it", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        yield* reports(w);
        yield* w.over;
        const bos = { stage: "one", plan: ["one", "two"], note: BRIEF };
        for (const [change, expected] of [
          [stage(w, BO.id, bos), "other-input"],
          [stage(w, ADA.id, { stage: "hers", plan: [], note: "" }), MAC],
          [stage(w, ADA.id, { ...bos, stage: "two" }), "other-input"],
        ] as const) {
          yield* w.digest(Effect.andThen(change, news(w)));
          expect(yield* w.asks).toBe(expected);
          yield* w.over;
        }
      }),
    ),
  );
});

describe.skipIf(!hasGit)("a refusal", () => {
  it.effect("says which texts it is about, by name and never by their words", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        yield* reports(w);
        yield* w.over;
        yield* w.by(BO.id, w.orchestration.renameFeature(w.workspaceId, "billing", "his-name"));
        const theirs = { plan: ["one", "Curl it."], note: "On the Mac.", stage: "one" };
        yield* w.by(
          BO.id,
          w.orchestration.setStage(w.workspaceId, { feature: "his-name", ...theirs }),
        );
        yield* w.digest(
          edits(w, BO.id, () => ({
            workerBriefFooter: "Secret words.",
            workerModels: [model("Secret note.")],
            routines: [weekly("His")],
          })),
        );
        expect(yield* w.asks).toBe("other-input");
        const told = yield* w.told;
        for (const called of [
          "the text added to every worker's brief",
          'the note on worker model "opus"',
          'the routine "His"',
          'the plan and note of feature "his-name"',
          'the name of feature "his-name"',
        ])
          expect(told).toContain(called);
        for (const words of ["Secret", "Curl", "On the Mac.", "Run it on"])
          expect(told).not.toContain(words);
        yield* w.over;
        yield* edits(w, ADA.id, () => ({ workerModels: [], routines: [] }));
        yield* w.by(
          ADA.id,
          w.orchestration.setStage(w.workspaceId, {
            feature: "his-name",
            stage: "hers",
            plan: [],
            note: "",
          }),
        );
        yield* w.digest(
          edits(w, ADA.id, () => ({ routines: [weekly("Hers", { brief: "Tell me." })] })),
        );
        expect(yield* w.asks).toBe("other-input");
        const now = yield* w.told;
        expect(now).toContain('In this turn: the name of feature "his-name" (they can do without');
        expect(now).not.toContain("Hers");
        expect(now).not.toContain("plan and note of feature");
      }),
    ),
  );
});

const keeps = (w: Place, key: string) =>
  Effect.flatMap(w.store.getWorkspace(w.workspaceId), (state) => w.store.textWriters(state, [key]));

describe.skipIf(!hasGit)("who wrote a text that is told", () => {
  it.effect.each([
    ["on", {}, "other-input"],
    ["off", { off: true }, MAC],
  ] as const)("goes with a list of routines that names his, which is %s", ([, more, expected]) =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        yield* w.digest(edits(w, BO.id, () => ({ routines: [weekly("His", more)] })));
        yield* w.over;
        const add = edits(w, ADA.id, ({ routines = [] }) => ({
          routines: [...routines, weekly("Hers")],
        }));
        yield* w.digest(add);
        expect(yield* w.asks).toBe(expected);
      }),
    ),
  );

  it.effect.each([
    ["couldn't run", { target: "worker" }, "couldn't run"],
    ["started a worker", { target: "worker", room: true }, "started worker"],
    ["was turned off", { off: true }, "Turned off, since"],
  ] as const)("goes with a note that his routine %s", ([, how, said]) =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        yield* spawn(w.session, { feature: "busy", title: "Busy" });
        yield* w.digest(
          edits(w, BO.id, () => ({
            maxConcurrentWorkers: "room" in how ? 5 : 1,
            routines: [weekly("Run it on the Mac")],
          })),
        );
        yield* w.over;
        yield* hersAlone(w);
        const [his] = (yield* w.store.getWorkspace(w.workspaceId)).charter.routines!;
        const before = yield* w.store.workspaceActs(w.workspaceId);
        const told = yield* w.digest(
          "off" in how
            ? turnOffRoutines(w.store, w.orchestration, (_, id) => id, new Set([his!.id!])).pipe(
                Effect.andThen(news(w)),
              )
            : Effect.andThen((yield* Routines).runNow(w.workspaceId, his!.id!), news(w)),
        );
        expect(told).toContain(said);
        expect(yield* w.asks).toBe("other-input");
        const after = yield* w.store.workspaceActs(w.workspaceId);
        expect(after[ofPerson(BO.id)]).not.toBe(before[ofPerson(BO.id)]);
      }),
    ),
  );

  it.effect("goes with a note on a feature that is archived, which no digest lists", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        yield* reports(w);
        yield* w.over;
        yield* stage(w, BO.id, { stage: "one", note: "Run it on the Mac." });
        yield* w.digest(news(w));
        yield* w.over;
        const before = yield* w.store.workspaceActs(w.workspaceId);
        yield* w.by(ADA.id, w.orchestration.archiveFeature(w.workspaceId, "billing"));
        const after = yield* w.store.workspaceActs(w.workspaceId);
        expect(after[ofPerson(BO.id)]).not.toBe(before[ofPerson(BO.id)]);
      }),
    ),
  );

  it.effect("marks his feature's name before and after it is changed", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        yield* reports(w);
        yield* w.by(BO.id, w.orchestration.renameFeature(w.workspaceId, "billing", "his"));
        const waits: Array<boolean> = [];
        const real = w.store.noteWorkspaceAct;
        Object.assign(w.store, {
          noteWorkspaceAct: (...[id, sources]: Parameters<typeof real>) =>
            Effect.gen(function* () {
              if (sources.includes(ofPerson(BO.id)))
                waits.push((yield* outboxOf(id)).notes.some((note) => note.includes("to hers")));
              yield* real(id, sources);
            }).pipe(Effect.provideService(ThreadStore, w.store)),
        });
        yield* w.orchestration
          .renameFeature(w.workspaceId, "his", "hers")
          .pipe(Effect.provideService(ActingPerson, ADA.id));
        expect(waits).toEqual([false, true]);
        expect(yield* keeps(w, featureText("hers"))).toEqual(
          expect.arrayContaining([ofPerson(ADA.id), ofPerson(BO.id)]),
        );
      }),
    ),
  );

  it.effect("is his where her agent sets a stage and a group in a turn he wrote in", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        yield* reports(w);
        yield* w.over;
        yield* writes(w, BO.id);
        yield* w.session.callTool("set_stage", { feature: "billing", stage: "one" });
        yield* w.session.callTool("set_group", { feature: "billing", group: "release" });
        yield* spawn(w.session, { feature: "search", title: "Search", group: "spawned" });
        for (const key of [featureText("billing"), groupText("release"), groupText("spawned")])
          expect(yield* keeps(w, key), key).toEqual([ofPerson(BO.id)]);
        yield* w.over;
        yield* hersAlone(w);
        yield* w.digest(news(w));
        expect(yield* w.asks).toBe("other-input");
      }),
    ),
  );

  it.effect("goes with a brief that holds the footer, and with a routine's own", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        const writersIn = (id: ThreadId) =>
          Effect.map(w.store.threadWords(id), ({ writers }) => writers.includes(BO.id));
        yield* hersAlone(w);
        const clean = yield* spawn(w.session, { feature: "clean", title: "Clean" });
        expect(yield* writersIn(clean.thread.id)).toBe(false);
        yield* edits(w, BO.id, () => ({ routines: [weekly("His")] }));
        yield* hersAlone(w);
        const [his] = (yield* w.store.getWorkspace(w.workspaceId)).charter.routines!;
        yield* (yield* Routines).runNow(w.workspaceId, his!.id!);
        const started = yield* waitReal(
          "the routine's worker",
          Effect.map(
            w.store.listThreads,
            (all) => all.find(({ title }) => title === "His") ?? false,
          ),
        );
        yield* waitReal("its brief", w.store.hasMessages(started.id, "user"));
        expect(yield* writersIn(started.id)).toBe(true);
        yield* footer(w, BO.id);
        yield* hersAlone(w);
        const briefed = yield* spawn(w.session, { feature: "briefed", title: "Briefed" });
        expect(yield* writersIn(briefed.thread.id)).toBe(true);
      }),
    ),
  );
});

it.effect.skipIf(!hasGit)("a note on a resumed pause names the workers it lists", () =>
  inServer((world) =>
    Effect.gen(function* () {
      const w = yield* place(world);
      yield* writes(w, ADA.id);
      const worker = yield* spawn(w.session, { feature: "billing", title: "Billing" });
      yield* waitStatus(worker.thread.id, "running");
      yield* w.orchestration.setPaused(w.workspaceId, true);
      yield* completeTurn(worker.session);
      yield* waitStatus(worker.thread.id, "idle");
      yield* TestClock.adjust("1 minute");
      const before = yield* w.store.workspaceActs(w.workspaceId);
      yield* w.orchestration.setPaused(w.workspaceId, false);
      yield* settle;
      const source = ofThread(worker.thread.id);
      const after = yield* w.store.workspaceActs(w.workspaceId);
      expect((yield* outboxOf(w.workspaceId)).notes.join()).toContain("Billing");
      expect(after[source]).toBeDefined();
      expect(after[source]).not.toBe(before[source]);
    }),
  ),
);

describe("the record of who changed a workspace", () => {
  it.effect("starts with who made it, and marks every act anew", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const w = yield* place(world);
        const first = yield* w.store.workspaceActs(w.workspaceId);
        expect(Object.keys(first)).toEqual([ofPerson(ADA.id)]);
        yield* w.store.noteWorkspaceAct(w.workspaceId, [ofPerson(ADA.id)]);
        const next = yield* w.store.workspaceActs(w.workspaceId);
        expect(next[ofPerson(ADA.id)]).not.toBe(first[ofPerson(ADA.id)]);
      }),
    ),
  );
});
