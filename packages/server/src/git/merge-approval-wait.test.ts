import { describe, expect, it } from "@effect/vitest";
import type { Thread, ThreadId } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { waitReal } from "../orchestration/test-harness.ts";
import type { PendingMerge } from "../persistence/merge-fence.ts";
import {
  afterFailure,
  MOST_FAULTS_IN_A_ROW,
  tellWaitEnded,
  triedWhileWaiting,
} from "./merge-approval-wait.ts";
import { APPROVAL_WAIT, NOT_APPROVED } from "./merge-texts.ts";
import { answered, headOf, RECORDED, scenario, tipAfter } from "./moved-base-fixture.ts";

const both = [
  [5, RECORDED],
  [6, RECORDED],
] as const;
const ASKED = { says: answered(403, { message: "Asked.", code: "merge_waits_for_approval" }) };
const AWAY = { says: answered(503, { message: "Policy is away.", code: "merge_not_made" }) };
const NO_ANSWER = { says: answered(502, { message: "The route did not answer." }) };
const READ_FAILED = {
  says: "HTTP 502: The route did not answer. (https://api.github.com/graphql)",
};
const count = (all: ReadonlyArray<string>, what: string) => all.join().split(what).length - 1;

const fails = (fate: { readonly says: string }) => ({ said: fate.says, lost: false });

describe("a fault while a merge waits for a person's yes", () => {
  it.live.each([
    ["the host's 503", AWAY],
    ["a 502 with nothing known", NO_ANSWER],
    ["a 502 of a read before the merge", { says: "HTTP 502: The route did not answer." }],
    ["a gh that timed out", "lost-unapplied"],
  ] as const)("doesn't end the wait, and the later yes merges it: %s", ([, fault]) =>
    scenario(
      {
        numbers: [5],
        passed: [[5, RECORDED]],
        launch: (nth) => (nth === 2 ? fault : nth <= 3 ? ASKED : undefined),
      },
      ({ service, threads, merged, launches, notices, store }) =>
        Effect.gen(function* () {
          yield* service.check(threads[0]!);
          yield* waitReal(
            "it merged",
            Effect.sync(() => merged.length === 1),
          );
          yield* waitReal(
            "the thread is told, and the base's merge is settled",
            Effect.gen(function* () {
              const settled = (yield* store.listMergeFences)[0]?.pending === undefined;
              return settled && count(yield* notices(), "Gram merged") === 1;
            }),
          );
          expect(launches).toEqual([5, 5, 5, 5]);
          expect(count(yield* notices(), "stays armed")).toBe(1);
          expect(count(yield* notices(), "couldn't merge")).toBe(0);
        }),
    ),
  );

  it.live.each([
    ["the host's 503, which sent nothing: it holds back no other", AWAY, [6]],
    ["a read of gh's before the merge: it holds back no other", READ_FAILED, [6]],
    ["a 502 that may have merged: it holds the base, also once asked again", NO_ANSWER, []],
  ] as const)("%s", ([, fault, others]) =>
    scenario(
      { numbers: [5, 6], passed: both, launch: (nth) => (nth === 2 ? fault : ASKED) },
      ({ service, threads, launches, store }) =>
        Effect.gen(function* () {
          yield* service.check(threads[0]!);
          yield* waitReal(
            "asked again after the fault",
            Effect.sync(() => launches.length >= 4),
          );
          yield* service.check(threads[1]!);
          yield* Effect.sleep(Duration.millis(400));
          expect([...new Set(launches.filter((number) => number !== 5))]).toEqual(others);
          if (others.length === 0)
            expect((yield* store.listMergeFences)[0]?.pending).toMatchObject({
              pr: { number: 5 },
              triedBefore: true,
            });
        }),
    ),
  );

  it.live("goes on after a restart, though its last try is unclear", () =>
    scenario(
      {
        numbers: [5],
        passed: [[5, RECORDED]],
        recheckMs: 60_000,
        launch: (nth) => [ASKED, NO_ANSWER][nth - 1],
      },
      ({ service, restart, store, threads, merged, launches }) =>
        Effect.gen(function* () {
          yield* service.check(threads[0]!);
          yield* waitReal(
            "it waits",
            Effect.map(
              store.getThread(threads[0]!),
              (t) => t.boundPr?.mergeWaiting?.why === APPROVAL_WAIT,
            ),
          );
          yield* service.check(threads[0]!);
          yield* waitReal(
            "the unclear try",
            Effect.sync(() => launches.length === 2),
          );
          yield* Effect.sleep(Duration.millis(100));
          const restored = yield* restart;
          yield* restored.check(threads[0]!);
          yield* waitReal(
            "it merged",
            Effect.sync(() => merged.length === 1),
          );
        }),
    ),
  );

  it.live("is given up after many in a row, and the orchestrator is told", () =>
    scenario(
      {
        numbers: [5, 6],
        recheckMs: 5,
        passed: both,
        launch: (nth) => (nth === 1 ? ASKED : AWAY),
      },
      ({ service, threads, launches, store, notices }) =>
        Effect.gen(function* () {
          const [worker, orchestrator] = [threads[0]!, threads[1]!];
          yield* store.updateThread(worker, (t) => ({
            ...t,
            spawnedBy: { threadId: orchestrator, feature: "invented" },
          }));
          const { workspaceId } = yield* store.getThread(worker);
          yield* store.updateWorkspace(workspaceId!, (state) => ({
            ...state,
            workspace: { ...state.workspace, orchestratorThreadId: orchestrator },
          }));
          yield* service.check(worker);
          yield* waitReal(
            "both are told",
            Effect.map(notices(), (texts) => count(texts, "faults in a row") === 2),
          );
          expect(count(yield* notices(), "On your worker")).toBe(1);
          expect(launches).toHaveLength(1 + MOST_FAULTS_IN_A_ROW);
          expect((yield* store.getThread(worker)).boundPr?.mergeWhenReady?.failedOn).toBe(
            headOf(5),
          );
        }),
    ),
  );

  it.live("is as before where nobody was asked: the merge is given up at once", () =>
    scenario(
      { numbers: [5], passed: [[5, RECORDED]], launch: () => AWAY },
      ({ service, threads, launches, notices }) =>
        Effect.gen(function* () {
          yield* service.check(threads[0]!);
          yield* waitReal(
            "the thread is told",
            Effect.map(notices(), (texts) => count(texts, "couldn't merge") === 1),
          );
          yield* Effect.sleep(Duration.millis(100));
          expect(launches).toEqual([5]);
        }),
    ),
  );
});

describe("what a wait leaves behind", () => {
  const NO = { says: answered(403, { message: "No.", code: "merge_not_made" }) };

  it.live.each([
    ["a read of gh's before the merge", READ_FAILED, true],
    ["an answer that may have merged", NO_ANSWER, false],
  ] as const)("the person's no after %s", ([, fault, frees]) =>
    scenario(
      { numbers: [5, 6], passed: both, launch: (nth) => [ASKED, fault, NO][nth - 1] },
      ({ service, threads, launches, notices }) =>
        Effect.gen(function* () {
          yield* service.check(threads[0]!);
          yield* waitReal(
            "the wait ended",
            Effect.map(notices(), (texts) => count(texts, "couldn't merge") === 1),
          );
          yield* service.check(threads[1]!);
          if (frees)
            yield* waitReal(
              "the other launched",
              Effect.sync(() => launches.includes(6)),
            );
          else {
            yield* Effect.sleep(Duration.millis(200));
            expect(launches).not.toContain(6);
          }
        }),
    ),
  );

  const landsUnseen = { ...NO_ANSWER, lands: true } as const;
  const IN_HAND = { says: "GraphQL: Merge already in progress (mergePullRequest)" };
  const passedOnAnyTip = [0, 1, 2, 3].flatMap((merges) =>
    [5, 6].map((number) => [number, tipAfter(merges)] as const),
  );

  it.live.each([
    ["found by a look", IN_HAND],
    ["found by the next try", undefined],
  ] as const)(
    "a try that landed while GitHub showed it open doesn't outdate the tip it made: %s",
    ([, later]) => {
      let open = true;
      return scenario(
        {
          numbers: [5, 6],
          passed: passedOnAnyTip,
          stuckTip: true,
          lagging: () => open,
          launch: (nth) => (nth === 1 ? ASKED : nth === 2 ? landsUnseen : later),
        },
        ({ service, threads, launches }) =>
          Effect.gen(function* () {
            yield* service.check(threads[0]!);
            yield* waitReal(
              "tried again on the new tip",
              Effect.sync(() => launches.length >= 3),
            );
            open = false;
            yield* service.check(threads[1]!);
            yield* waitReal(
              "the other launched, on the tip that merge made",
              Effect.sync(() => launches.includes(6)),
            );
          }),
      );
    },
  );

  it.live("nor does it outdate a tip that somebody else has pushed on top of it since", () => {
    let open = true;
    return scenario(
      {
        numbers: [5, 6],
        passed: passedOnAnyTip,
        lagging: () => open,
        launch: (nth) => (nth === 1 ? ASKED : nth === 2 ? landsUnseen : IN_HAND),
      },
      ({ service, threads, launches, moveTip, store }) =>
        Effect.gen(function* () {
          yield* service.check(threads[0]!);
          yield* waitReal(
            "it landed",
            Effect.sync(() => launches.length >= 2),
          );
          moveTip();
          yield* waitReal(
            "tried again on the later tip",
            Effect.map(store.listMergeFences, ([fence]) => fence?.pending?.tip === tipAfter(2)),
          );
          open = false;
          yield* service.check(threads[1]!);
          yield* waitReal(
            "the other launched on it",
            Effect.sync(() => launches.includes(6)),
          );
        }),
    );
  });

  it.live.each([
    ["the tip is still from before the merge", "behind", true],
    ["the two went apart", "diverged", true],
    ["GitHub can't say", undefined, false],
    ["GitHub says something new", "sideways", false],
    ["the look for its own commit fails", "ahead", false, true],
  ] as const)("once it landed, and %s", ([, status, known, commitFails]) => {
    let open = true;
    return scenario(
      {
        numbers: [5, 6],
        passed: passedOnAnyTip,
        lagging: () => open,
        compareRead: () => status,
        commitFails: commitFails === true,
        launch: (nth) => (nth === 1 ? ASKED : nth === 2 ? landsUnseen : IN_HAND),
      },
      ({ service, threads, launches, store }) =>
        Effect.gen(function* () {
          yield* service.check(threads[0]!);
          yield* waitReal(
            "tried again on the new tip",
            Effect.sync(() => launches.length >= 3),
          );
          open = false;
          const fence = Effect.map(store.listMergeFences, (rows) => rows[0]);
          if (known)
            yield* waitReal(
              "the tip counts as outdated",
              Effect.map(
                fence,
                (at) => at?.pending === undefined && at?.moved.includes(tipAfter(1)) === true,
              ),
            );
          else {
            yield* Effect.sleep(Duration.millis(200));
            expect((yield* fence)?.pending).toBeDefined();
          }
          yield* service.check(threads[1]!);
          yield* Effect.sleep(Duration.millis(150));
          expect(launches).not.toContain(6);
        }),
    );
  });
});

describe("a read of GitHub that fails while a merge waits", () => {
  it.live.each(["right after the host asked", "before a later try"] as const)(
    "%s: the wait goes on, and its end is told to the orchestrator",
    (when) => {
      let failing = false;
      let since: number | undefined;
      const afterwards = when === "right after the host asked";
      return scenario(
        {
          numbers: [5, 6],
          recheckMs: 5,
          passed: both,
          stateRead: () => (failing && afterwards ? "unread" : "OPEN"),
          headRead: () => (failing && afterwards ? "" : headOf(5)),
          unreadable: (number) => number === 5 && failing && !afterwards,
          launch: (nth) => {
            failing = nth === 1;
            return nth === 1 ? ASKED : AWAY;
          },
        },
        ({ service, threads, store, notices }) =>
          Effect.gen(function* () {
            const [worker, orchestrator] = [threads[0]!, threads[1]!];
            yield* store.updateThread(worker, (t) => ({
              ...t,
              spawnedBy: { threadId: orchestrator, feature: "invented" },
            }));
            const { workspaceId } = yield* store.getThread(worker);
            yield* store.updateWorkspace(workspaceId!, (state) => ({
              ...state,
              workspace: { ...state.workspace, orchestratorThreadId: orchestrator },
            }));
            const waiting = Effect.map(store.getThread(worker), (t) => t.boundPr?.mergeWaiting);
            yield* service.check(worker);
            yield* waitReal(
              "it waits",
              Effect.map(waiting, (at) => {
                since = at?.why === APPROVAL_WAIT ? at.since : undefined;
                return since !== undefined;
              }),
            );
            expect((yield* store.listMergeFences)[0]?.pending).toBeUndefined();
            if (!afterwards) {
              yield* Effect.sleep(Duration.millis(120));
              expect(yield* waiting).toMatchObject({ why: APPROVAL_WAIT, since });
            }
            failing = false;
            yield* waitReal(
              "both are told that it ended",
              Effect.map(notices(), (texts) => count(texts, "faults in a row") === 2),
            );
            expect(count(yield* notices(), "stays armed")).toBe(1);
          }),
      );
    },
  );

  it.live.each([
    ["after nine faults", 9, 0],
    ["before another fault", 0, 1],
  ] as const)("more of them than faults allowed, %s, don't end the wait", ([, before, after]) => {
    let unread = 0;
    const lastBefore = 1 + before;
    return scenario(
      {
        numbers: [5],
        recheckMs: 2,
        passed: [[5, RECORDED]],
        unreadable: () => unread > 0 && unread-- > 0,
        launch: (nth) => {
          if (nth === lastBefore) unread = 2 * MOST_FAULTS_IN_A_ROW;
          if (nth === 1) return ASKED;
          return nth <= lastBefore + after ? AWAY : undefined;
        },
      },
      ({ service, threads, merged, launches }) =>
        Effect.gen(function* () {
          yield* service.check(threads[0]!);
          yield* waitReal(
            "it merged",
            Effect.sync(() => merged.length === 1),
          );
          expect(unread).toBe(0);
          expect(launches).toHaveLength(lastBefore + after + 1);
        }),
    );
  });

  it.live("so does gh's own, a rate limit's too, however many come in a row", () => {
    const reads = [429, 403, 502, 404].map((status) => ({
      says: `HTTP ${status}: No answer (https://api.github.com/graphql)`,
    }));
    const failing = 2 * MOST_FAULTS_IN_A_ROW;
    return scenario(
      {
        numbers: [5],
        recheckMs: 2,
        passed: [[5, RECORDED]],
        launch: (nth) =>
          nth === 1 ? ASKED : nth <= 1 + failing ? reads[nth % reads.length] : undefined,
      },
      ({ service, threads, merged, launches, notices }) =>
        Effect.gen(function* () {
          yield* service.check(threads[0]!);
          yield* waitReal(
            "the later yes merged it",
            Effect.sync(() => merged.length === 1),
          );
          expect(launches).toHaveLength(failing + 2);
          expect(count(yield* notices(), "couldn't merge")).toBe(0);
        }),
    );
  });

  it("gh's own ends the merge as before where nobody was asked, and the wait after a day", () => {
    const limited = { said: "HTTP 429: Slow down (https://api.github.com/graphql)", lost: false };
    expect(afterFailure(limited, { since: undefined, faults: 0, now: 0 })).toEqual({
      why: limited.said,
    });
    expect(afterFailure(limited, { since: 0, faults: 0, now: 23 * 3_600_000 })).toEqual({
      why: NOT_APPROVED,
    });
  });

  it("counts against the day, not against the faults in a row", () => {
    const unread = { said: "its state on GitHub couldn't be read", lost: false, unread: true };
    const day = 23 * 3_600_000;
    expect(afterFailure(unread, { since: 0, faults: 99, now: day - 1 })).toBe("fault");
    expect(afterFailure(unread, { since: 0, faults: 0, now: day })).toEqual({ why: NOT_APPROVED });
  });
});

describe("when a wait ends", () => {
  const HOUR = 3_600_000;
  const at = (since: number | undefined, faults = 0, now = HOUR) => ({ since, faults, now });

  it("goes on through faults up to a bound, and a day at most", () => {
    expect(afterFailure(fails(AWAY), at(0, MOST_FAULTS_IN_A_ROW - 2))).toBe("fault");
    expect(afterFailure(fails(AWAY), at(0, MOST_FAULTS_IN_A_ROW - 1))).toHaveProperty("why");
    for (const fate of [ASKED, AWAY, NO_ANSWER]) {
      expect(afterFailure(fails(fate), at(0, 0, 23 * HOUR - 1))).toMatch(/asked|fault/);
      expect(afterFailure(fails(fate), at(0, 0, 23 * HOUR))).toEqual({ why: NOT_APPROVED });
    }
  });

  it("ends at once on a person's no or any other refusal", () => {
    for (const status of [400, 403, 409]) {
      const no = {
        said: answered(status, { message: "No.", code: "merge_not_made" }),
        lost: false,
      };
      expect(afterFailure(no, at(0))).toEqual({ why: no.said });
    }
    const unmergeable = "GraphQL: Pull Request is not mergeable (mergePullRequest)";
    expect(afterFailure({ said: unmergeable, lost: false }, at(0))).toEqual({ why: unmergeable });
  });

  it("only its own unclear try may be tried again", () => {
    const pr = { repo: "acme/app", number: 12 };
    const intent = { method: "squash", allowedBy: "user", setAt: 3 } as const;
    const thread = { id: "t" } as unknown as Thread;
    const own = { pr, threadId: thread.id, head: "a", at: 1, setAt: 3, waitingSince: 1 };
    const { waitingSince: _none, ...neverAsked } = own;
    const tries: ReadonlyArray<readonly [PendingMerge, boolean]> = [
      [own, true],
      [neverAsked, false],
      [{ ...own, head: "b" }, false],
      [{ ...own, setAt: 2 }, false],
      [{ ...own, threadId: "other" as ThreadId }, false],
      [{ ...own, pr: { ...pr, number: 13 } }, false],
    ];
    for (const [pending, may] of tries)
      expect(triedWhileWaiting(pending, { thread, pr, head: "a", intent })).toBe(may);
  });

  it.effect("tells the person where there is no orchestrator", () =>
    Effect.gen(function* () {
      const published: unknown[] = [];
      const deps = {
        store: { getWorkspace: () => Effect.die("not asked") },
        runtimes: { sendNotice: () => Effect.die("not sent") },
        hub: { publish: (event: unknown) => Effect.sync(() => void published.push(event)) },
      } as unknown as Parameters<typeof tellWaitEnded>[0];
      const thread = { id: "t", title: "Mine" } as unknown as Thread;
      yield* tellWaitEnded(deps, thread, { repo: "acme/app", number: 12 }, "It ended.");
      expect(published).toEqual([
        expect.objectContaining({ type: "notify", kind: "error", threadId: "t" }),
      ]);
    }),
  );
});
