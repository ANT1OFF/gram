import type {
  GitState,
  HumanReview,
  HumanReviewNotice,
  PrCheckRun,
  PrReview,
  PrReviewState,
  PrStatus,
  ReviewNotice,
  ThreadId,
} from "@gram/contracts";

import {
  applySuggestion,
  Pr,
  PrLookupError,
  type PrDetailResponse,
  ReviewActionError,
} from "@gram/git";
import { PrCommentReads } from "../git/pr-comments.ts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { gatedHubLayer, type PublishGate } from "../events/gated-hub.ts";
import { gitPlatformTest } from "../git/platform.ts";
import { GitStatePublisher, type GitStateObserver } from "../git/publisher.ts";
import { PrReviews } from "../git/review.ts";
import { removeDir, tempDir } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { ClonedRuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { BabysitLive } from "./service.ts";

import { badge, HEAD_A, HEAD_B, noThreads, reviewState } from "./review-test-fixtures.ts";

export const world: {
  observer: GitStateObserver | undefined;
  state: GitState | undefined;
  /** The badge of a PR bound from elsewhere, which the checkout's `state` doesn't carry. */
  boundBadge: PrStatus | undefined;
  /** What a lookup of a bound PR with its reviews answers. */
  reviewedBadge: PrStatus | undefined;
  review: PrReview;
  /** When set, review fetches wait for it; `fetchStarted` opens once one is waiting. */
  fetchGate: Deferred.Deferred<void> | undefined;
  fetchStarted: Deferred.Deferred<void> | undefined;
  checkRuns: ReadonlyArray<PrCheckRun> | undefined;
  /** Each checks lookup's repo, number and stamp. */
  checksAsked: Array<readonly [string | undefined, number, string | undefined]>;
  /** `sha>head` → whether head contains sha; absent means unknown locally. */
  ancestry: Map<string, boolean>;
  calls: Array<string>;
  /** What the publisher's `lookupPr` finds of a PR by number. */
  lookedUp: PrStatus | undefined;
} = {
  observer: undefined,
  state: undefined,
  boundBadge: undefined,
  reviewedBadge: undefined,
  review: { available: true, threads: [] },
  fetchGate: undefined,
  fetchStarted: undefined,
  checkRuns: [],
  checksAsked: [],
  ancestry: new Map(),
  calls: [],
  lookedUp: undefined,
};

/** Clears the fakes; the observer stays, since each test's layer registers it before the test runs. */
export const reset = () => {
  world.state = undefined;
  world.boundBadge = undefined;
  world.reviewedBadge = undefined;
  world.review = { available: true, threads: [] };
  world.fetchGate = undefined;
  world.fetchStarted = undefined;
  world.checkRuns = [];
  world.checksAsked = [];
  world.ancestry = new Map();
  world.calls = [];
  world.lookedUp = undefined;
};

export const FakePublisher = Layer.succeed(GitStatePublisher, {
  stateFor: () => Effect.sync(() => world.state),
  badgeFor: () => Effect.sync(() => world.boundBadge ?? world.state?.pr),
  extraBadgesFor: () => Effect.sync(() => world.state?.extraPrs ?? []),
  stateForThread: () => Effect.sync(() => world.state),
  reconcile: () => Effect.void,
  checksRead: () => Effect.void,
  refresh: () => Effect.void,
  sweep: Effect.void,
  sync: Effect.void,
  hold: () => Effect.succeed(Effect.void),
  observe: (observer) =>
    Effect.sync(() => {
      world.observer = observer;
    }),
  watchPrs: () => Effect.void,
  watchedBadge: () => Effect.succeed(undefined),
  lookupPr: () =>
    Effect.sync(() => (world.lookedUp === undefined ? Option.none() : Option.some(world.lookedUp))),
});

export const MockPr = Layer.succeed(Pr, {
  status: (_cwd, bound) =>
    Effect.sync(() => (bound?.reviews === true ? world.reviewedBadge : world.state?.pr)),
  checks: (_cwd, number, repo, options) =>
    Effect.suspend(() => {
      world.checksAsked.push([repo, number, options?.stamp]);
      return world.checkRuns === undefined
        ? Effect.fail(new PrLookupError({ message: "Checkout is unreachable." }))
        : Effect.succeed(world.checkRuns);
    }),
  prime: () => Effect.void,
  seenChecks: () => Effect.succeed(undefined),
  detail: () =>
    Effect.sync(
      () =>
        ({
          available: true,
          detail: { checkRuns: world.checkRuns },
        }) as unknown as PrDetailResponse,
    ),
});

export const FakeReviews = Layer.succeed(PrReviews, {
  fetch: () =>
    Effect.gen(function* () {
      if (world.fetchStarted !== undefined) yield* Deferred.succeed(world.fetchStarted, undefined);
      if (world.fetchGate !== undefined) yield* Deferred.await(world.fetchGate);
      return world.review;
    }),
  reply: (_workTree, reviewThreadId, body) =>
    Effect.sync(() => {
      world.calls.push(`reply ${reviewThreadId} ${body}`);
      return { id: "PRRC_9", author: "me", body, createdAt: "2026-09-16T10:02:00Z", url: "u" };
    }),
  resolve: (_workTree, reviewThreadId) =>
    Effect.sync(() => void world.calls.push(`resolve ${reviewThreadId}`)),
  comment: (_workTree, repo, number, body) =>
    Effect.sync(() => void world.calls.push(`comment ${repo}#${number} ${body}`)),
  applySuggestion,
  rerun: (_workTree, repo, runId) =>
    Effect.sync(() => void world.calls.push(`rerun ${repo} ${runId}`)),
  isPushed: (_workTree, sha, head) => Effect.sync(() => world.ancestry.get(`${sha}>${head}`)),
});

/** Who may push, as GitHub would say: everyone but `stranger`; `unreachable`'s isn't answered. */
export const FakeCommentReads = Layer.succeed(PrCommentReads, {
  fetch: () => Effect.succeed([]),
  permission: (_workTree, _repo, login) =>
    login === "unreachable"
      ? Effect.fail(new ReviewActionError({ message: "offline" }))
      : Effect.succeed(login === "stranger" ? ("read" as const) : ("write" as const)),
});

/** The gate babysit's "Babysit stopped" notice waits on, when a test sets one. */
export const stopNoticeGate: { current: PublishGate | undefined } = { current: undefined };

/** Babysit with its stop notices held at `stopNoticeGate`; everything else is `TestLayer`'s. */
export const GatedStopLayer = BabysitLive.pipe(
  Layer.provide(FakeCommentReads),
  Layer.provide(
    gatedHubLayer(
      (event) => event.type === "notify" && event.title.startsWith("Babysit stopped"),
      () => stopNoticeGate.current,
    ),
  ),
  Layer.provideMerge(FakePublisher),
  Layer.provideMerge(ClonedRuntimeTestLayer),
  Layer.provideMerge(
    gitPlatformTest({
      pr: MockPr,
      prReviews: FakeReviews,
      config: { monitorSettleDelay: Duration.seconds(30) },
    }),
  ),
);

export const TestLayer = BabysitLive.pipe(
  Layer.provide(FakeCommentReads),
  Layer.provideMerge(FakePublisher),
  Layer.provideMerge(ClonedRuntimeTestLayer),
  Layer.provideMerge(
    gitPlatformTest({
      pr: MockPr,
      prReviews: FakeReviews,
      config: { monitorSettleDelay: Duration.seconds(30) },
    }),
  ),
);

export const observer = Effect.suspend(() =>
  world.observer === undefined
    ? Effect.die(new Error("babysit never observed the publisher"))
    : Effect.succeed(world.observer),
);

/** A thread bound to #12 with the review monitor on. */
export const monitoredThread = Effect.gen(function* () {
  const store = yield* ThreadStore;
  yield* store.updateSettings((settings) => ({
    ...settings,
    reviewBots: [
      {
        loginPattern: "example-code-review[bot]",
        rereviewCommand: "/agent review",
        canApprove: true,
      },
    ],
  }));
  const dir = tempDir();
  yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(dir)));
  const runtimes = yield* ThreadRuntimes;
  const thread = yield* runtimes.create({
    projectRoot: dir,
    checkout: { kind: "main", path: dir },
  });
  yield* runtimes.updateThread(thread.id, (t) => ({
    ...t,
    boundPr: { repo: "acme/web", number: 12, monitor: true, reviewMonitor: true },
  }));
  world.state = stateWith(badge());
  return thread.id;
});

/** `monitoredThread` in the middle of a turn its agent hasn't finished. */
export const busyThread = Effect.gen(function* () {
  const id = yield* monitoredThread;
  const control = yield* FakeAgentControl;
  yield* (yield* ThreadRuntimes).send(id, { text: "work" });
  const session = yield* waitFor(
    "the running turn",
    control.latest(id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
  );
  return { id, session };
});

export const stateWith = (pr: PrStatus): GitState => ({
  repo: true,
  worktree: false,
  head: pr.headRefOid ?? "",
  changesToken: "c",
  changedFiles: 0,
  behindBase: 0,
  aheadBase: 0,
  conflicts: false,
  pr,
});

export const publish = (threadId: ThreadId, pr: PrStatus) =>
  Effect.gen(function* () {
    world.state = stateWith(pr);
    const thread = yield* (yield* ThreadStore).getThread(threadId);
    yield* (yield* observer).onState(thread, world.state);
  });

/** Rebinds `threadId` to acme/api's #12, which the checkout's own acme/web#12 isn't. */
export const bindElsewhere = (threadId: ThreadId) =>
  Effect.gen(function* () {
    yield* (yield* ThreadRuntimes).updateThread(threadId, (t) => ({
      ...t,
      boundPr: { repo: "acme/api", number: 12, monitor: true, reviewMonitor: true },
    }));
  });

/** acme/api#12's badge, as the publisher gives a thread bound to it. */
export const apiBadge = (overrides: Partial<PrStatus> = {}) =>
  badge({ url: "https://github.com/acme/api/pull/12", headRefOid: HEAD_B, ...overrides });

/** Publishes `pr` as the badge of the PR `threadId` is bound to from elsewhere. */
export const publishBound = (threadId: ThreadId, pr: PrStatus) =>
  Effect.gen(function* () {
    world.boundBadge = pr;
    const thread = yield* (yield* ThreadStore).getThread(threadId);
    yield* (yield* observer).onState(thread, { ...stateWith(badge()), pr });
  });

export const round = (threadId: ThreadId, reviewId = "PRR_2") =>
  Effect.gen(function* () {
    yield* (yield* observer).onRound(threadId, { number: 12, reviewId, counts: noThreads });
  });

/** Every input sent, steered or queued to the thread's agent. */
export const inputs = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const control = yield* FakeAgentControl;
    const runtimes = yield* ThreadRuntimes;
    const sent = control.sessions
      .filter((s) => s.options.threadId === threadId)
      .flatMap((s) => [...s.sent, ...s.steered]);
    const summary = (yield* runtimes.snapshot).find((s) => s.thread.id === threadId);
    return [...sent, ...(summary?.queue ?? []).map((q) => q.input)];
  });

export const notices = (threadId: ThreadId) =>
  inputs(threadId).pipe(
    Effect.map((all) =>
      all.flatMap((input): ReadonlyArray<ReviewNotice> =>
        input.notice?.kind === "review" ? [input.notice] : [],
      ),
    ),
  );

export const humanNotices = (threadId: ThreadId) =>
  inputs(threadId).pipe(
    Effect.map((all) =>
      all.flatMap((input): ReadonlyArray<HumanReviewNotice> =>
        input.notice?.kind === "humanReview" ? [input.notice] : [],
      ),
    ),
  );

export const personReview = (
  id: string,
  author: string,
  verdict: HumanReview["verdict"],
  body = "",
): HumanReview => ({
  id,
  author,
  verdict,
  commitOid: HEAD_A,
  submittedAt: "2026-09-25T10:00:00Z",
  body,
});

/** The badge with people's `humanReviews` on it, bot state as `bot` leaves it. */
export const reviewedBy = (
  humanReviews: ReadonlyArray<HumanReview>,
  bot: Partial<PrReviewState> = {},
) => badge({ review: reviewState({ ...bot, humanReviews }) });

export const babysitOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    return (yield* (yield* ThreadStore).getThread(threadId)).babysit;
  });

/** Lets the delivery fiber run without moving the clock. */
export const quiet = Effect.gen(function* () {
  for (let i = 0; i < 200; i++) yield* Effect.yieldNow;
});

/**
 * The thread's agent ends each turn it runs until it rests with nothing queued, as a worker does
 * between rounds: a notice queued behind a turn goes out once that turn ends.
 */
export const turnsDone = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const control = yield* FakeAgentControl;
    const runtimes = yield* ThreadRuntimes;
    const summary = runtimes.snapshot.pipe(
      Effect.map((all) => all.find((s) => s.thread.id === threadId)),
    );
    for (let i = 0; i < 10; i++) {
      const now = yield* summary;
      if (now?.status !== "running") {
        if ((now?.queue.length ?? 0) === 0) return;
        yield* quiet;
        continue;
      }
      const session = yield* control.latest(threadId);
      const sent = session.sent.length;
      yield* session.completeTurn();
      yield* waitFor(
        "the turn's end",
        summary.pipe(Effect.map((s) => s?.status !== "running" || session.sent.length > sent)),
      );
    }
  });
