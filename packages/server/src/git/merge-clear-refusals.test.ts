import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { markGithubRelayed } from "../embedding/github-relay.ts";
import type { ThreadStore } from "../persistence/thread-store.ts";
import { waitReal } from "../orchestration/test-harness.ts";
import { APPROVAL_WAIT, refusedText } from "./merge-texts.ts";
import { answered, headOf, RECORDED, scenario } from "./moved-base-fixture.ts";

const both = [
  [5, RECORDED],
  [6, RECORDED],
] as const;

const waiting = (store: ThreadStore["Service"], id: ThreadId) =>
  Effect.map(store.getThread(id), (t) => t.boundPr?.mergeWaiting);

describe("a merge that was clearly refused", () => {
  const NOT_MADE = answered(403, { message: "No.", code: "merge_not_made" });
  const NOT_MERGEABLE = "GraphQL: Pull Request is not mergeable (mergePullRequest)";
  const refusedFirst = { numbers: [5, 6], passed: both } as const;

  it.live.each([
    ["the host's, which says so", NOT_MADE, "OPEN", headOf(5)],
    ["the host's while it is away", answered(503, { code: "merge_not_made" }), "OPEN", headOf(5)],
    ["the host's, of a head that moved since", NOT_MADE, "OPEN", headOf(9)],
    ["the host's, of one closed since", NOT_MADE, "CLOSED", headOf(5)],
    ["GitHub's not mergeable", NOT_MERGEABLE, "OPEN", headOf(5)],
    [
      "GitHub's, of a required check",
      'GraphQL: Required status check "ci" is expected. (mergePullRequest)',
      "OPEN",
      headOf(5),
    ],
  ] as const)("a clear refusal holds back no other merge: %s", ([, says, state, head]) =>
    scenario(
      {
        ...refusedFirst,
        launch: (nth) => (nth === 1 ? { says } : undefined),
        stateRead: () => state,
        headRead: () => head,
      },
      ({ service, threads, launches, store, notices }) =>
        Effect.gen(function* () {
          yield* service.check(threads[0]!);
          yield* waitReal(
            "the first is refused",
            Effect.map(notices(), (texts) =>
              texts.some((text) => text.includes("couldn't merge example/project#5")),
            ),
          );
          expect((yield* store.listMergeFences)[0]?.pending).toBeUndefined();
          yield* service.check(threads[1]!);
          yield* waitReal(
            "the second launched",
            Effect.sync(() => launches.includes(6)),
          );
          expect(launches).toEqual([5, 6]);
          expect((yield* notices()).join()).not.toMatch(/project#5 at 5{7} isn't known/);
        }),
    ),
  );

  it.live.each([
    ["GitHub has it in hand", "GraphQL: Merge already in progress (mergePullRequest)", "OPEN", 5],
    [
      "GitHub failed on it",
      "GraphQL: Something went wrong while executing your query (mergePullRequest)",
      "OPEN",
      5,
    ],
    ["a 4xx that isn't on the list", answered(403, { message: "No." }), "OPEN", 5],
    ["not mergeable, but closed since", NOT_MERGEABLE, "CLOSED", 5],
    ["not mergeable, but at another head since", NOT_MERGEABLE, "OPEN", 9],
    ["not mergeable, but merged at another head", NOT_MERGEABLE, "MERGED", 9],
    [
      "a moved head, which GitHub then shows",
      "GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)",
      "OPEN",
      9,
    ],
  ] as const)("an answer that isn't clear holds the base: %s", ([, says, state, head]) =>
    scenario(
      {
        ...refusedFirst,
        launch: (nth) => (nth === 1 ? { says } : undefined),
        stateRead: () => state,
        headRead: () => headOf(head),
      },
      ({ service, threads, launches, store }) =>
        Effect.gen(function* () {
          yield* service.check(threads[0]!);
          yield* waitReal(
            "the first launched",
            Effect.sync(() => launches.length === 1),
          );
          yield* service.check(threads[1]!);
          yield* Effect.sleep(Duration.millis(200));
          expect(launches).toEqual([5]);
          expect((yield* store.listMergeFences)[0]?.pending?.head).toBe(headOf(5));
        }),
    ),
  );

  it.live("GitHub's refusal frees the base only once the pull request could be read again", () => {
    let state = "unread";
    return scenario(
      {
        ...refusedFirst,
        launch: (nth) => (nth === 1 ? { says: NOT_MERGEABLE } : undefined),
        stateRead: () => state,
      },
      ({ service, threads, launches, store }) =>
        Effect.gen(function* () {
          yield* service.check(threads[0]!);
          yield* waitReal(
            "the first launched",
            Effect.sync(() => launches.length === 1),
          );
          yield* Effect.sleep(Duration.millis(100));
          expect((yield* store.listMergeFences)[0]?.pending?.head).toBe(headOf(5));
          expect(launches).toEqual([5]);
          state = "OPEN";
          yield* waitReal(
            "the second launched, since the base is free",
            Effect.sync(() => launches.includes(6)),
          );
        }),
    );
  });

  it.live("a refused one that somebody merged at another head is on record as a moved base", () =>
    scenario(
      {
        ...refusedFirst,
        launch: () => ({ says: NOT_MADE }),
        stateRead: () => "MERGED",
        headRead: () => headOf(9),
      },
      ({ service, threads, store }) =>
        Effect.gen(function* () {
          yield* service.check(threads[0]!);
          yield* waitReal(
            "the base is free, and has moved",
            Effect.map(
              store.listMergeFences,
              ([fence]) =>
                fence !== undefined &&
                fence.pending === undefined &&
                fence.moved.includes(RECORDED),
            ),
          );
        }),
    ),
  );

  const ASKED = { says: answered(403, { message: "Asked.", code: "merge_waits_for_approval" }) };

  it.live(
    "a merge a person was asked about stays armed, says so once, and merges after a yes",
    () =>
      scenario(
        {
          numbers: [5, 6],
          passed: both,
          recheckMs: 20,
          launch: (nth) => (nth <= 3 ? ASKED : undefined),
        },
        ({ service, threads, merged, launches, store, notices }) =>
          Effect.gen(function* () {
            yield* service.check(threads[0]!);
            yield* waitReal(
              "it asked again, and merged",
              Effect.sync(() => merged.length === 1),
            );
            expect(launches).toEqual([5, 5, 5, 5]);
            const told = (yield* notices()).join();
            expect(told.split("stays armed").length - 1).toBe(1);
            expect(told).not.toMatch(/couldn't merge|isn't known/);
            yield* waitReal(
              "the intent is done",
              Effect.map(
                store.getThread(threads[0]!),
                (t) => t.boundPr?.mergeWhenReady === undefined,
              ),
            );
          }),
      ),
  );

  it.live("a merge that waits for a yes holds back no other", () =>
    scenario(
      {
        numbers: [5, 6],
        passed: both,
        recheckMs: 60_000,
        launch: (nth) => (nth === 1 ? ASKED : undefined),
      },
      ({ service, threads, merged, store }) =>
        Effect.gen(function* () {
          yield* service.check(threads[0]!);
          yield* waitReal(
            "it waits",
            Effect.map(waiting(store, threads[0]!), (w) => w?.why === APPROVAL_WAIT),
          );
          expect((yield* store.listMergeFences)[0]?.pending).toBeUndefined();
          yield* service.check(threads[1]!);
          yield* waitReal(
            "the second merged",
            Effect.sync(() => merged.includes(6)),
          );
          expect((yield* store.getThread(threads[0]!)).boundPr?.mergeWhenReady).toBeDefined();
        }),
    ),
  );

  it.live("a merge nobody approved within a day is given up, so nobody is asked anew", () =>
    scenario(
      { numbers: [5], passed: [[5, RECORDED]], recheckMs: 60_000, launch: () => ASKED },
      ({ service, threads, launches, store, notices }) =>
        Effect.gen(function* () {
          yield* service.check(threads[0]!);
          yield* waitReal(
            "it waits",
            Effect.map(waiting(store, threads[0]!), (w) => w?.why === APPROVAL_WAIT),
          );
          yield* store.updateThread(threads[0]!, (t) => ({
            ...t,
            boundPr: {
              ...t.boundPr!,
              mergeWaiting: { ...t.boundPr!.mergeWaiting!, since: Date.now() - 23 * 3_600_000 },
            },
          }));
          yield* service.check(threads[0]!);
          yield* waitReal(
            "the thread is told",
            Effect.map(notices(), (texts) => texts.join().includes("nobody approved it")),
          );
          yield* service.check(threads[0]!);
          yield* Effect.sleep(Duration.millis(100));
          expect(launches).toEqual([5, 5]);
        }),
    ),
  );

  const HOSTS_NO = answered(403, { message: "No." });
  it.live.each([
    ["a host's no from before it had codes", HOSTS_NO, {}, true],
    ["GitHub's not mergeable", NOT_MERGEABLE, {}, true],
    ["one it told of before this launch", HOSTS_NO, { after: 60_000 }, false],
    ["words that aren't Gram's", HOSTS_NO, { author: "user" }, false],
    ["one whose pull request has moved on", HOSTS_NO, { head: headOf(9) }, false],
    ["an answer that isn't clear", answered(502, { message: "Bad Gateway" }), {}, false],
    ["a merge in hand", "GraphQL: Merge already in progress (mergePullRequest)", {}, false],
  ] as const)("a fence from before Gram kept why is read back: %s", ([, says, how, frees]) => {
    const { after, author, head }: { after?: number; author?: "user"; head?: string } = how;
    return scenario(
      { ...refusedFirst, recheckMs: 60_000, headRead: () => head ?? headOf(5) },
      ({ restart, threads, launches, store }) =>
        Effect.gen(function* () {
          markGithubRelayed(true);
          yield* Effect.addFinalizer(() => Effect.sync(() => markGithubRelayed(false)));
          const pr = { repo: "example/project", number: 5 };
          const now = Date.now();
          yield* store.putMergeFence({
            key: "example/project\u0000main",
            moved: [],
            pending: {
              pr,
              threadId: threads[0]!,
              head: headOf(5),
              tip: RECORDED,
              at: now + (after ?? 0),
            },
          });
          yield* store.upsertMessage(threads[0]!, {
            id: "notice",
            role: "user",
            metadata: { createdAt: now + 1, author: author ?? "server" },
            parts: [{ type: "text", text: refusedText({ ...pr, monitor: true }, headOf(5), says) }],
          });
          const restored = yield* restart;
          yield* restored.check(threads[1]!);
          if (frees)
            yield* waitReal(
              "the second launched",
              Effect.sync(() => launches.includes(6)),
            );
          else {
            yield* Effect.sleep(Duration.millis(300));
            expect(launches).toEqual([]);
            expect((yield* store.listMergeFences)[0]?.pending).toBeDefined();
          }
        }),
    );
  });
});
