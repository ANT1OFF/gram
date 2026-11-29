import {
  agentOwnsPrEvents,
  effectiveCheckout,
  initialBabysitState,
  InvalidState,
  MONITOR_MARK_REVIEWS_MAX,
  mergeStateAllowsMerge,
  ORCHESTRATOR_HAS_NO_PR,
  requiredChecksOf,
  reviewBotsOf,
  samePr,
  serializeHumanReviewNotice,
  serializeReviewNotice,
  type BabysitBudget,
  type BabysitState,
  type BoundPr,
  type GitState,
  type HumanReviewNotice,
  type PrStatus,
  type ReviewNotice,
  type ReviewRound,
  type Thread,
  type ThreadId,
  type ThreadNotFound,
} from "@gram/contracts";
import { canWrite, Pr } from "@gram/git";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { randomUUID } from "node:crypto";
import { forThread } from "../embedding/gh-thread.ts";
import { EventHub } from "../events/event-hub.ts";
import { upsertsChanging } from "../events/upsert-changes.ts";
import { asBackground } from "../github/budget.ts";
import { PrCommentReads } from "../git/pr-comments.ts";
import {
  applyPrEdit,
  bindingOf,
  bindingsOf,
  bindMainPr,
  editBinding,
  editPr,
  isBadgeOf,
  isMainPr,
  unmarked,
  type PrRef,
} from "../git/extra-prs.ts";
import { GitRefresh, GitServerConfig } from "../git/platform.ts";
import { GitStatePublisher } from "../git/publisher.ts";
import { makeTargets, type PrTarget } from "./targets.ts";
import { makeMarkWriter, snapshotMark as markOfSnapshot } from "./marks.ts";
import { PrReviews } from "../git/review.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { failingChecks } from "./check-notice.ts";
import {
  buildReport,
  alreadyReported,
  checkDecision,
  ciRunOf,
  citedShas,
  countRound,
  isCiOnly,
  isCiReason,
  isReadyToMerge,
  kickoffText,
  leavesWork,
  markDeclined,
  markedSnapshot,
  markHandled,
  noticeReasons,
  openFindings,
  pickBot,
  short,
  stopReasonOf,
  uncountedReview,
  unresolvedBotThreads,
  type Halt,
  type MonitorSnapshot,
  type NoticeReason,
} from "./rules.ts";

export type { PrTarget };

interface Watched {
  readonly threadId: ThreadId;
  readonly extra?: PrRef | undefined;
}

const keyOf = ({ threadId, extra }: Watched) =>
  extra === undefined ? threadId : `${threadId}|${extra.repo.toLowerCase()}#${extra.number}`;

export interface BabysitShape {
  /** Turns babysitting on, binding the branch's PR with its review monitor, or off. Never on an orchestrator. */
  setEnabled(
    threadId: ThreadId,
    enabled: boolean,
    budget?: BabysitBudget,
  ): Effect.Effect<Thread, ThreadNotFound | InvalidState>;
  /**
   * Turns the review monitor on or off: on `pr`, a PR the thread binds, or else its main PR, binding
   * the branch's when none is bound. Not on for an orchestrator.
   */
  setReviewMonitor(
    threadId: ThreadId,
    enabled: boolean,
    pr?: PrRef,
  ): Effect.Effect<BoundPr | undefined, ThreadNotFound | InvalidState>;
  /** The PR the thread's review work is on; none for an orchestrator. */
  target(threadId: ThreadId): Effect.Effect<PrTarget | undefined, ThreadNotFound>;
  /** The first SHA `body` cites as a fix ("Fixed in <sha>") that `head` contains. */
  pushedFix(cwd: string, body: string, head: string | undefined): Effect.Effect<string | undefined>;
  /**
   * Counts the agent's reply while babysitting: a reply citing a pushed fix resolves the thread,
   * any other reply is a decline.
   */
  recordReply(
    threadId: ThreadId,
    reviewThreadId: string,
    fix: string | undefined,
  ): Effect.Effect<{ readonly resolved: boolean }>;
  recordResolved(threadId: ThreadId, reviewThreadId: string): Effect.Effect<void>;
  recordRereview(threadId: ThreadId, head: string): Effect.Effect<void>;
}

const BABYSIT_KEYS = ["review:", "babysit:", "human-review:"];

const reviewNoticeKey = (pr: { readonly repo: string; readonly number: number }) =>
  `review:${pr.repo}#${pr.number}`;

const humanReviewKey = (pr: { readonly repo: string; readonly number: number }) =>
  `human-review:${pr.repo}#${pr.number}`;

const kickoffKey = (pr: { readonly repo: string; readonly number: number }) =>
  `babysit:${pr.repo}#${pr.number}`;

const dropped = (threadId: ThreadId, why: string, taken: ReadonlySet<NoticeReason>) =>
  Effect.logDebug("review notice dropped").pipe(
    Effect.annotateLogs({ threadId, why, reasons: [...taken].join(",") }),
  );

export class Babysit extends Context.Service<Babysit, BabysitShape>()("@gram/server/Babysit") {}

export const BabysitLive = Layer.effect(
  Babysit,
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const hub = yield* EventHub;
    const runtimes = yield* ThreadRuntimes;
    const publisher = yield* GitStatePublisher;
    const reviews = yield* PrReviews;
    const pr = yield* Pr;
    const config = yield* GitServerConfig;
    const refreshes = yield* GitRefresh;
    const commentReads = Option.getOrUndefined(yield* Effect.serviceOption(PrCommentReads));

    const seen = new Map<string, MonitorSnapshot>();
    const reasons = new Map<string, Set<NoticeReason>>();
    const roundCounts = new Map<string, number>();
    const announced = new Map<string, string>();
    const noticeTimers = yield* FiberMap.make<string>();
    const rereviewTimers = yield* FiberMap.make<string>();
    const finishers = yield* FiberMap.make<ThreadId>();
    const rereviewHeads = new Map<string, string>();
    const due = yield* Queue.unbounded<Watched>();
    const humanSeen = new Map<string, ReadonlySet<string>>();
    const humanPending = new Map<string, Set<string>>();
    const humanScheduled = new Set<string>();
    const humanQueued = new Map<string, ReadonlySet<string>>();
    const humanDue = yield* Queue.unbounded<Watched>();
    const watchedPrs = new Map<string, string>();
    const heldForReviews = new Set<string>();
    const delivering = new Set<string>();
    const { target, extraTarget, onMachine, readReviews, fetchReview } = yield* makeTargets;
    const writeMark = yield* makeMarkWriter;
    const targetOf = (w: Watched) =>
      w.extra === undefined ? target(w.threadId) : extraTarget(w.threadId, w.extra);

    const updateWatching = <A>(
      threadId: ThreadId,
      f: (state: BabysitState) => readonly [BabysitState, A],
    ) =>
      Effect.gen(function* () {
        let result: A | undefined;
        yield* runtimes
          .updateThread(threadId, (thread) => {
            if (thread.babysit?.phase !== "watching") return thread;
            const [next, value] = f(thread.babysit);
            result = value;
            return { ...thread, babysit: next };
          })
          .pipe(Effect.ignore);
        return result;
      });

    const forgetTimers = (threadId: string) =>
      Effect.gen(function* () {
        reasons.delete(threadId);
        announced.delete(threadId);
        rereviewHeads.delete(threadId);
        heldForReviews.delete(threadId);
        yield* FiberMap.remove(noticeTimers, threadId);
        yield* FiberMap.remove(rereviewTimers, threadId);
      });

    const stop = (threadId: ThreadId, number: number, halt: Halt) =>
      Effect.gen(function* () {
        const stopped = yield* updateWatching(threadId, (state) => [
          { ...state, phase: "stopped", stopReason: halt.reason, stopDetail: halt.detail },
          true,
        ]);
        yield* forgetTimers(threadId);
        yield* Effect.logDebug("babysit stopped").pipe(
          Effect.annotateLogs({ threadId, reason: halt.reason, detail: halt.detail }),
        );
        if (stopped === true) {
          const thread = yield* store.getThread(threadId).pipe(Effect.option);
          if (Option.isSome(thread) && agentOwnsPrEvents(thread.value)) {
            return yield* runtimes
              .sendNotice(threadId, `babysit-stopped:${number}`, {
                text: `Babysitting stopped on #${number}: ${halt.detail}. Pick the PR up from here.`,
              })
              .pipe(Effect.ignore);
          }
          yield* hub.publish({
            type: "notify",
            kind: "needsInput",
            title: `Babysit stopped on #${number}`,
            body: halt.detail,
            threadId,
          });
        }
      });

    const finish = (found: PrTarget, badge: PrStatus) =>
      Effect.gen(function* () {
        const review = yield* fetchReview(found.cwd, found.bound);
        const report = yield* updateWatching(found.thread.id, (state) => {
          const value = buildReport(state, badge, review);
          return [{ ...state, phase: "done", report: value }, value];
        });
        yield* forgetTimers(found.thread.id);
        if (report === undefined) return;
        yield* runtimes
          .emitChunk(found.thread.id, {
            type: "data-babysit-report",
            id: randomUUID(),
            data: report,
          })
          .pipe(Effect.ignore);
        yield* runtimes.markCompleted(found.thread.id, "agent").pipe(Effect.ignore);
        if (agentOwnsPrEvents(found.thread)) {
          return yield* runtimes
            .sendNotice(found.thread.id, `babysit-ready:${badge.number}`, {
              text: `#${badge.number} is ready to merge: approved on head, required checks green, GitHub would merge it. Not merged.`,
            })
            .pipe(Effect.ignore);
        }
        yield* hub.publish({
          type: "notify",
          kind: "done",
          title: `#${badge.number} is ready to merge`,
          body: "Approved on head, required checks green, GitHub would merge it. Not merged.",
          threadId: found.thread.id,
        });
      });

    const requestRereview = (threadId: ThreadId, head: string) =>
      Effect.gen(function* () {
        rereviewHeads.delete(threadId);
        const found = yield* target(threadId).pipe(Effect.orElseSucceed(() => undefined));
        const badge = found?.badge;
        const state = found?.thread.babysit;
        if (found === undefined || badge === undefined || state?.phase !== "watching") return;
        if (
          found.thread.parked ||
          badge.headRefOid !== head ||
          badge.reviewUnread === true ||
          badge.review?.verdictOnHead !== undefined ||
          badge.review?.roundInFlight === true ||
          state.rereviewRequestedOn === head
        )
          return;
        const bot = pickBot(reviewBotsOf(yield* store.getSettings), badge.review?.bots ?? []);
        if (bot === undefined) return;
        const posted = yield* reviews
          .comment(found.cwd, found.bound.repo, found.bound.number, bot.rereviewCommand)
          .pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
            asBackground,
          );
        if (!posted) return;
        yield* updateWatching(threadId, (s) => [{ ...s, rereviewRequestedOn: head }, true]);
        yield* asBackground(refreshes.request(found.cwd, true, { expectChange: true }));
      });

    const armRereview = (thread: Thread, badge: PrStatus, state: BabysitState) =>
      Effect.gen(function* () {
        const head = badge.headRefOid;
        const quiet =
          head !== undefined &&
          badge.reviewUnread !== true &&
          badge.review?.verdictOnHead === undefined &&
          badge.review?.roundInFlight !== true &&
          requiredChecksOf(badge) !== "pending" &&
          state.rereviewRequestedOn !== head;
        if (!quiet) {
          rereviewHeads.delete(thread.id);
          return yield* FiberMap.remove(rereviewTimers, thread.id);
        }
        if (rereviewHeads.get(thread.id) === head) return;
        rereviewHeads.set(thread.id, head);
        yield* FiberMap.run(
          rereviewTimers,
          thread.id,
          Effect.sleep(config.babysitQuietWindow).pipe(
            Effect.andThen(requestRereview(thread.id, head).pipe(forThread(thread.id))),
          ),
        );
      });

    const watch = (found: PrTarget, badge: PrStatus) =>
      Effect.gen(function* () {
        const { thread } = found;
        const state = thread.babysit;
        if (state?.phase !== "watching") return;
        if (badge.state !== "OPEN") {
          const halt = stopReasonOf(state, badge);
          if (halt !== undefined) {
            return yield* FiberMap.run(finishers, thread.id, stop(thread.id, badge.number, halt), {
              onlyIfMissing: true,
            }).pipe(Effect.asVoid);
          }
        }
        const head = badge.headRefOid;
        if (head !== undefined && head !== state.lastHead) {
          if (
            state.lastHead !== undefined &&
            (yield* reviews.isPushed(found.cwd, state.lastHead, head)) === false
          ) {
            const halt: Halt = {
              reason: "forcePush",
              detail: `${short(head)} doesn't contain the previous head ${short(state.lastHead)}`,
            };
            return yield* FiberMap.run(finishers, thread.id, stop(thread.id, badge.number, halt), {
              onlyIfMissing: true,
            }).pipe(Effect.asVoid);
          }
          yield* updateWatching(thread.id, (s) => [{ ...s, lastHead: head }, true]);
        }
        if (isReadyToMerge(badge)) {
          return yield* FiberMap.run(finishers, thread.id, finish(found, badge), {
            onlyIfMissing: true,
          }).pipe(Effect.asVoid);
        }
        yield* armRereview(thread, badge, state);
      });

    const schedule = (w: Watched, added: ReadonlyArray<NoticeReason>) =>
      Effect.gen(function* () {
        const key = keyOf(w);
        const pending = reasons.get(key) ?? new Set<NoticeReason>();
        for (const reason of added) pending.add(reason);
        reasons.set(key, pending);
        yield* Effect.logDebug("review notice scheduled").pipe(
          Effect.annotateLogs({ threadId: w.threadId, reasons: [...pending].join(",") }),
        );
        yield* FiberMap.run(
          noticeTimers,
          key,
          Effect.sleep(config.monitorSettleDelay).pipe(Effect.andThen(Queue.offer(due, w))),
        );
      });

    const forgetMonitor = (key: string) =>
      Effect.gen(function* () {
        seen.delete(key);
        humanSeen.delete(key);
        humanPending.delete(key);
        humanQueued.delete(key);
        humanScheduled.delete(key);
        yield* forgetTimers(key);
      });

    const stopTerminalMonitor = (w: Watched, bound: BoundPr) =>
      Effect.gen(function* () {
        watchedPrs.delete(keyOf(w));
        yield* forgetMonitor(keyOf(w));
        yield* runtimes
          .updateThread(w.threadId, (thread) =>
            editBinding(thread, bound, (current) => ({
              ...unmarked(current),
              reviewMonitor: false,
            })),
          )
          .pipe(Effect.ignore);
        yield* runtimes.dropNotices(w.threadId, (key) =>
          [reviewNoticeKey(bound), humanReviewKey(bound), kickoffKey(bound)].includes(key),
        );
      });

    const onPrState = (thread: Thread, extra: BoundPr | undefined, badge: PrStatus | undefined) =>
      Effect.gen(function* () {
        const w: Watched = { threadId: thread.id, extra };
        const key = keyOf(w);
        const bound = extra ?? thread.boundPr;
        const babysat = (found: PrStatus, on: BoundPr) =>
          extra === undefined
            ? watch({ thread, bound: on, cwd: effectiveCheckout(thread).path, badge: found }, found)
            : Effect.void;
        if (
          bound?.reviewMonitor === true &&
          badge !== undefined &&
          isBadgeOf(badge, bound) &&
          badge.state !== "OPEN"
        ) {
          yield* babysat(badge, bound);
          return yield* stopTerminalMonitor(w, bound);
        }
        if (
          thread.parked ||
          bound?.reviewMonitor !== true ||
          badge === undefined ||
          !isBadgeOf(badge, bound)
        ) {
          watchedPrs.delete(key);
          return yield* forgetMonitor(key);
        }
        const watchedPr = `${bound.repo.toLowerCase()}#${bound.number}`;
        const before = watchedPrs.get(key);
        watchedPrs.set(key, watchedPr);
        if (before !== undefined && before !== watchedPr) yield* forgetMonitor(key);
        yield* onHumanReviews(w, badge, bound);
        const previous = seen.get(key) ?? markedSnapshot(bound.seen, badge.headRefOid);
        const current: MonitorSnapshot = {
          checks: requiredChecksOf(badge),
          running: badge.failedRunInProgress === true,
          ...(badge.reviewUnread === true
            ? {
                verdict: previous?.head === badge.headRefOid ? previous?.verdict : undefined,
                reviewed: previous?.reviewed ?? false,
              }
            : { verdict: badge.review?.verdictOnHead, reviewed: true }),
          head: badge.headRefOid,
          mergeState: badge.mergeState,
        };
        seen.set(key, current);
        const remember = Effect.suspend(() =>
          (reasons.get(key)?.size ?? 0) === 0 && !delivering.has(key)
            ? writeMark(thread.id, bound, snapshotMark(key, badge, current, false))
            : Effect.void,
        );
        if (badge.reviewUnread !== true && heldForReviews.delete(key)) yield* schedule(w, []);
        yield* babysat(badge, bound);
        const babysitting =
          extra === undefined && thread.babysit?.phase === "watching" ? thread.babysit : undefined;
        if (
          babysitting !== undefined &&
          uncountedReview(babysitting, badge.review) !== undefined &&
          reasons.get(key)?.has("round") !== true
        )
          yield* schedule(w, ["round"]);
        if (previous === undefined) {
          if (babysitting !== undefined && current.checks === "failing")
            yield* schedule(w, ["ciCatchUp"]);
          return yield* remember;
        }
        if (current.checks === "pending") {
          const pending = reasons.get(key);
          for (const reason of pending ?? []) if (isCiReason(reason)) pending?.delete(reason);
          if (pending?.size === 0) {
            reasons.delete(key);
            yield* FiberMap.remove(noticeTimers, key);
          }
        }
        const added = noticeReasons(previous, current);
        if (added.length > 0) yield* schedule(w, added);
        yield* remember;
      });

    const onState = (thread: Thread, state: GitState) =>
      Effect.gen(function* () {
        yield* onPrState(thread, undefined, state.pr);
        const followed = new Set<string>();
        for (const extra of thread.extraPrs ?? []) {
          followed.add(keyOf({ threadId: thread.id, extra }));
          const badge = state.extraPrs?.find((each) => isBadgeOf(each, extra));
          yield* onPrState(thread, extra, badge);
        }
        for (const key of watchedPrs.keys())
          if (key.startsWith(`${thread.id}|`) && !followed.has(key)) {
            watchedPrs.delete(key);
            yield* forgetMonitor(key);
          }
      });

    const toldPeople = (threadId: string, kept: ReadonlyArray<string> | undefined) => {
      const people = humanSeen.get(threadId);
      if (people === undefined) return kept;
      const pending = humanPending.get(threadId);
      return [...people].filter((id) => pending?.has(id) !== true).slice(-MONITOR_MARK_REVIEWS_MAX);
    };
    const snapshotMark = (key: string, badge: PrStatus, current: MonitorSnapshot, told: boolean) =>
      markOfSnapshot(badge, current, told, (kept) => toldPeople(key, kept));

    const onHumanReviews = (w: Watched, badge: PrStatus, bound: BoundPr) =>
      Effect.gen(function* () {
        if (badge.reviewUnread === true) return;
        const key = keyOf(w);
        const people = badge.review?.humanReviews ?? [];
        const kept = bound.seen?.humanReviews;
        const known = humanSeen.get(key) ?? (kept === undefined ? undefined : new Set(kept));
        humanSeen.set(key, new Set([...(known ?? []), ...people.map((review) => review.id)]));
        if (known === undefined) return;
        const pending = humanPending.get(key) ?? new Set<string>();
        for (const review of people) if (!known.has(review.id)) pending.add(review.id);
        if (pending.size === 0) return;
        humanPending.set(key, pending);
        if (humanScheduled.has(key)) return;
        humanScheduled.add(key);
        yield* Queue.offer(humanDue, w);
      });

    const deliverHuman = (w: Watched) =>
      Effect.gen(function* () {
        const { threadId } = w;
        const key = keyOf(w);
        humanScheduled.delete(key);
        const found = yield* targetOf(w).pipe(Effect.orElseSucceed(() => undefined));
        const bound = found?.bound;
        if (found?.badge === undefined || bound?.reviewMonitor !== true) return;
        if (found.thread.parked) return;
        if (found.badge.state !== "OPEN") return yield* stopTerminalMonitor(w, bound);
        if (found.badge.reviewUnread === true) return;
        const fresh = new Set([...(humanPending.get(key) ?? []), ...(humanQueued.get(key) ?? [])]);
        humanPending.delete(key);
        humanQueued.delete(key);
        const reviewed = (found.badge.review?.humanReviews ?? []).toReversed();
        const writers = new Set<string>();
        const unverified = new Set<string>();
        for (const author of new Set(reviewed.map((review) => review.author))) {
          const permission =
            commentReads === undefined
              ? Option.none()
              : yield* asBackground(commentReads.permission(found.cwd, bound.repo, author)).pipe(
                  Effect.option,
                );
          if (Option.isNone(permission)) unverified.add(author);
          else if (canWrite(permission.value)) writers.add(author);
        }
        const held = reviewed.filter((r) => fresh.has(r.id) && unverified.has(r.author));
        if (held.length > 0) {
          humanPending.set(key, new Set(held.map((r) => r.id)));
          yield* Effect.logWarning("person review not verified; held for the next look").pipe(
            Effect.annotateLogs({ threadId, pr: bound.number, reviews: held.length }),
          );
        }
        const standing = reviewed.filter((review) => writers.has(review.author));
        const newReviewIds = standing.filter((review) => fresh.has(review.id)).map((r) => r.id);
        if (newReviewIds.length === 0) return;
        const notice: HumanReviewNotice = {
          kind: "humanReview",
          number: bound.number,
          ...(isMainPr(found.thread, bound) ? {} : { repo: bound.repo }),
          ...(found.badge.headRefOid === undefined ? {} : { headRefOid: found.badge.headRefOid }),
          reviews: standing,
          newReviewIds,
        };
        yield* Effect.logDebug("person review notice sent").pipe(
          Effect.annotateLogs({ threadId, pr: bound.number, reviews: newReviewIds.length }),
        );
        const sent = yield* runtimes
          .sendNotice(threadId, humanReviewKey(bound), {
            text: serializeHumanReviewNotice(notice, agentOwnsPrEvents(found.thread)),
            notice,
          })
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("person review notice not sent").pipe(
                Effect.annotateLogs({ threadId, error: String(error) }),
                Effect.as(undefined),
              ),
            ),
          );
        if (sent?.queued === true) humanQueued.set(key, new Set(newReviewIds));
        if (sent !== undefined) {
          yield* writeMark(threadId, bound, (mark) => {
            const humanReviews = toldPeople(key, mark?.humanReviews);
            return { ...mark, ...(humanReviews === undefined ? {} : { humanReviews }) };
          });
        }
      });

    const onRound = (threadId: ThreadId, round: ReviewRound) =>
      Effect.gen(function* () {
        const thread = yield* store.getThread(threadId).pipe(Effect.option);
        if (Option.isNone(thread)) return;
        const named = round.repo;
        const extra =
          named === undefined
            ? undefined
            : thread.value.extraPrs?.find((each) =>
                samePr(each, { repo: named, number: round.number }),
              );
        const bound = named === undefined ? thread.value.boundPr : extra;
        if (bound?.reviewMonitor !== true || bound.number !== round.number) return;
        const w: Watched = { threadId, extra };
        announced.set(keyOf(w), round.reviewId);
        yield* schedule(w, ["round"]);
      });

    const deliver = (w: Watched) =>
      Effect.suspend(() => {
        delivering.add(keyOf(w));
        return deliverNow(w).pipe(Effect.ensuring(Effect.sync(() => delivering.delete(keyOf(w)))));
      });

    const deliverNow = (w: Watched) =>
      Effect.gen(function* () {
        const { threadId } = w;
        const key = keyOf(w);
        const taken = reasons.get(key);
        const roundId = announced.get(key);
        reasons.delete(key);
        announced.delete(key);
        if (taken === undefined || taken.size === 0) return;
        const found = yield* targetOf(w).pipe(Effect.orElseSucceed(() => undefined));
        if (found?.badge === undefined)
          return yield* dropped(threadId, "no badge for the PR", taken);
        if (found.bound.reviewMonitor !== true)
          return yield* dropped(threadId, "review monitor off", taken);
        if (found.thread.parked) return yield* dropped(threadId, "thread archived", taken);
        const { thread, bound, cwd, badge } = found;
        if (badge.state !== "OPEN") return yield* stopTerminalMonitor(w, bound);
        const hasBot = reviewBotsOf(yield* store.getSettings).length > 0;
        if (!hasBot) {
          taken.delete("round");
          taken.delete("verdict");
          if (taken.size === 0) return yield* dropped(threadId, "no review bot configured", taken);
        }
        const told = seen.get(key);
        const phase = w.extra === undefined ? thread.babysit?.phase : undefined;
        if (phase === "done" || phase === "stopped")
          return yield* dropped(threadId, `babysit ${phase}`, taken);
        if (badge.reviewUnread === true && (taken.has("round") || taken.has("verdict"))) {
          const pending = reasons.get(key) ?? new Set<NoticeReason>();
          for (const reason of taken) pending.add(reason);
          reasons.set(key, pending);
          if (roundId !== undefined && !announced.has(key)) announced.set(key, roundId);
          heldForReviews.add(key);
          return yield* dropped(threadId, "held for a badge that read the reviews", taken);
        }
        const review = hasBot ? yield* fetchReview(cwd, bound) : undefined;
        const { blockers, suggestions } =
          review === undefined ? { blockers: [], suggestions: [] } : openFindings(review);
        const failed = requiredChecksOf(badge) === "failing";
        const details = failed ? yield* failingChecks(pr, cwd, bound, badge) : [];
        const failing = details ?? [];
        const failedWithoutDetails = failed && details === undefined;
        const runGoing = failed && badge.failedRunInProgress === true;
        if (phase === "watching" && runGoing && isCiOnly(taken))
          return yield* dropped(threadId, "a failed run is still going", taken);
        if (taken.has("merge")) {
          const actionable =
            ["DIRTY", "CONFLICTING", "BEHIND"].includes(badge.mergeState ?? "") ||
            (["CLEAN", "UNSTABLE"].includes(badge.mergeState ?? "") &&
              requiredChecksOf(badge) === "passing") ||
            (badge.mergeState === "BLOCKED" &&
              (failing.length > 0 ||
                failedWithoutDetails ||
                blockers.length > 0 ||
                (hasBot && badge.review?.verdictOnHead === "changesRequested")));
          if (!actionable) taken.delete("merge");
        }
        if (isCiOnly(taken) && failed && details?.length === 0)
          return yield* dropped(threadId, "no failing required checks", taken);
        if (taken.size === 0) return yield* dropped(threadId, "no actionable change", taken);
        const roundKey = `${bound.repo}#${bound.number}`;
        let round = taken.has("round")
          ? (roundCounts.get(roundKey) ?? 0) + 1
          : roundCounts.get(roundKey);
        if (round !== undefined) roundCounts.set(roundKey, round);
        let ciFailed: ReadonlyArray<string> = failing.map((check) => check.name);
        const head = badge.headRefOid ?? "";
        const decide = (state: BabysitState) => {
          const reviewId = uncountedReview(state, badge.review, roundId);
          const isRound =
            reviewId !== undefined ||
            (taken.has("round") &&
              roundId === undefined &&
              badge.review?.latestReviewId === undefined);
          const counted =
            isRound && review !== undefined
              ? {
                  ...(reviewId !== undefined && reviewId === state.existingReviewId
                    ? state
                    : countRound(state, unresolvedBotThreads(review))),
                  ...(reviewId === undefined ? {} : { countedReviewId: reviewId }),
                }
              : state;
          const checks = checkDecision(counted, runGoing ? [] : failing, head);
          return {
            state: checks.state,
            rerun: checks.rerun,
            real: checks.real,
            halt: checks.stop ?? stopReasonOf(checks.state, badge),
            rounds: checks.state.rounds,
            stale:
              (!isRound && taken.size === 1 && taken.has("round")) ||
              (taken.size === 1 && taken.has("ciCatchUp") && alreadyReported(state, failing, head)),
          };
        };
        const commit = updateWatching(threadId, (state) => {
          const decided = decide(state);
          return [decided.stale ? state : decided.state, decided];
        });
        const rerunFlakes = (checks: ReadonlyArray<{ readonly runId: string }>) =>
          Effect.forEach(
            checks,
            (check) => reviews.rerun(cwd, bound.repo, check.runId).pipe(Effect.ignore),
            { discard: true },
          );
        const watching = phase === "watching" ? thread.babysit : undefined;
        if (watching !== undefined) {
          const plan = decide(watching);
          if (plan.stale) return yield* dropped(threadId, "already counted or reported", taken);
          if (plan.halt !== undefined) {
            const halted = yield* commit;
            yield* rerunFlakes(halted?.rerun ?? []);
            return yield* stop(threadId, bound.number, plan.halt);
          }
          ciFailed = plan.real;
          round = plan.rounds;
          if (isCiOnly(taken) && failing.length > 0 && ciFailed.length === 0) {
            yield* rerunFlakes((yield* commit)?.rerun ?? []);
            return yield* dropped(threadId, "failing checks rerun as flakes", taken);
          }
        }
        const verdict = hasBot
          ? badge.reviewUnread === true
            ? seen.get(key)?.verdict
            : badge.review?.verdictOnHead
          : undefined;
        const notice: ReviewNotice = {
          kind: "review",
          number: bound.number,
          ...(isMainPr(thread, bound) ? {} : { repo: bound.repo }),
          ...(badge.headRefOid === undefined ? {} : { headRefOid: badge.headRefOid }),
          ...(verdict === undefined ? {} : { verdict }),
          ...(badge.mergeState === undefined ? {} : { mergeState: badge.mergeState }),
          ...(round === undefined ? {} : { round }),
          blockers,
          suggestions,
          ciFailed,
          ...ciRunOf(failing, ciFailed, runGoing, watching !== undefined),
        };
        const latest = yield* targetOf(w).pipe(Effect.orElseSucceed(() => undefined));
        if (
          latest?.badge?.state !== "OPEN" ||
          latest.bound.reviewMonitor !== true ||
          latest.bound.repo !== bound.repo ||
          latest.bound.number !== bound.number
        )
          return yield* dropped(threadId, "PR no longer monitored and open", taken);
        if (
          taken.size === 1 &&
          taken.has("merge") &&
          ((latest.badge.mergeState !== badge.mergeState &&
            !(
              mergeStateAllowsMerge(latest.badge.mergeState) &&
              mergeStateAllowsMerge(badge.mergeState)
            )) ||
            requiredChecksOf(latest.badge) !== requiredChecksOf(badge) ||
            latest.badge.headRefOid !== badge.headRefOid)
        )
          return yield* dropped(threadId, "merge state changed during lookup", taken);
        yield* Effect.logDebug("review notice sent").pipe(
          Effect.annotateLogs({
            threadId,
            pr: bound.number,
            reasons: [...taken].join(","),
            reviewFetched: review !== undefined,
            ...(round === undefined ? {} : { round }),
          }),
        );
        const delivered = yield* runtimes
          .sendNotice(threadId, reviewNoticeKey(bound), {
            text:
              serializeReviewNotice(notice, hasBot, agentOwnsPrEvents(thread)) +
              (failedWithoutDetails
                ? "\nRequired CI checks failed. Check details are unavailable."
                : ""),
            notice,
          })
          .pipe(
            Effect.as(true),
            Effect.catch((error) =>
              Effect.logWarning("review notice not sent").pipe(
                Effect.annotateLogs({ threadId, error: String(error) }),
                Effect.as(error._tag === "AgentUnavailable"),
              ),
            ),
          );
        if (!delivered) return;
        if (told !== undefined) {
          yield* writeMark(threadId, bound, snapshotMark(key, badge, told, true));
        }
        if (watching !== undefined) yield* rerunFlakes((yield* commit)?.rerun ?? []);
      });

    const refuseOrchestrator = (threadId: ThreadId) =>
      Effect.gen(function* () {
        const thread = yield* store.getThread(threadId);
        if (thread.role === "orchestrator") {
          return yield* new InvalidState({ message: ORCHESTRATOR_HAS_NO_PR, threadId });
        }
      });

    const setEnabled: BabysitShape["setEnabled"] = (threadId, enabled, budget) =>
      Effect.gen(function* () {
        if (!enabled) {
          yield* forgetTimers(threadId);
          return yield* runtimes.updateThread(threadId, (thread) => {
            const { babysit, ...rest } = thread;
            void babysit;
            return rest.boundPr === undefined
              ? rest
              : { ...rest, boundPr: { ...unmarked(rest.boundPr), reviewMonitor: false } };
          });
        }
        yield* refuseOrchestrator(threadId);
        const found = yield* target(threadId);
        if (found === undefined) {
          return yield* new InvalidState({
            message: "No pull request found for this thread's branch.",
            threadId,
          });
        }
        const startedAt = yield* Clock.currentTimeMillis;
        const read =
          found.badge === undefined || found.badge.reviewUnread === true
            ? yield* readReviews(found)
            : found.badge;
        const review = read?.review;
        const existing = review?.latestReviewId;
        const babysit: BabysitState = {
          ...initialBabysitState(startedAt, budget),
          ...(review === undefined || existing === undefined
            ? {}
            : leavesWork(review)
              ? { existingReviewId: existing }
              : { countedReviewId: existing }),
        };
        const updated = yield* runtimes.updateThread(threadId, (thread) => {
          const { mergeWhenReady: _, ...bound } = unmarked(thread.boundPr ?? found.bound);
          return bindMainPr({ ...thread, babysit }, { ...bound, reviewMonitor: true });
        });
        const watched = updated.boundPr ?? found.bound;
        yield* refreshes.request(found.cwd, true);
        yield* runtimes
          .sendNotice(threadId, kickoffKey(watched), {
            text: kickoffText(watched.number, updated, babysit.budget),
          })
          .pipe(Effect.ignore);
        seen.delete(threadId);
        const state = yield* publisher.stateFor(found.cwd);
        const badge = yield* publisher.badgeFor(updated);
        if (state !== undefined)
          yield* onState(updated, { ...state, ...(badge === undefined ? {} : { pr: badge }) });
        return updated;
      });

    const setReviewMonitor: BabysitShape["setReviewMonitor"] = (threadId, enabled, named) =>
      Effect.gen(function* () {
        if (enabled) yield* refuseOrchestrator(threadId);
        if (named !== undefined) {
          const { thread, refused } = yield* applyPrEdit(
            runtimes.updateThread,
            threadId,
            editPr(named, (bound) => ({
              ...(bound.reviewMonitor === true && enabled ? bound : unmarked(bound)),
              reviewMonitor: enabled,
            })),
          );
          if (refused !== undefined) return yield* new InvalidState({ message: refused, threadId });
          if (enabled) yield* refreshes.request(effectiveCheckout(thread).path, true);
          return bindingOf(thread, named);
        }
        const found =
          (yield* target(threadId)) ?? (enabled ? yield* onMachine(threadId) : undefined);
        if (found === undefined) {
          if (!enabled) return undefined;
          return yield* new InvalidState({
            message: "No pull request found for this thread's branch; bind one with pr_bind.",
            threadId,
          });
        }
        const updated = yield* runtimes.updateThread(threadId, (thread) =>
          bindMainPr(thread, {
            ...(thread.boundPr?.reviewMonitor === true && enabled
              ? thread.boundPr
              : unmarked(thread.boundPr ?? found.bound)),
            reviewMonitor: enabled,
          }),
        );
        if (enabled) yield* refreshes.request(found.cwd, true);
        return updated.boundPr ?? { ...found.bound, reviewMonitor: enabled };
      });

    const pushedFix: BabysitShape["pushedFix"] = (cwd, body, head) =>
      Effect.gen(function* () {
        if (head === undefined) return undefined;
        for (const sha of citedShas(body)) {
          if ((yield* reviews.isPushed(cwd, sha, head)) === true) return sha;
        }
        return undefined;
      });

    const recordResolved: BabysitShape["recordResolved"] = (threadId, reviewThreadId) =>
      updateWatching(threadId, (state) => [markHandled(state, reviewThreadId), true]).pipe(
        Effect.asVoid,
      );

    const recordReply: BabysitShape["recordReply"] = (threadId, reviewThreadId, fix) =>
      Effect.gen(function* () {
        const found = yield* target(threadId).pipe(Effect.orElseSucceed(() => undefined));
        if (found?.thread.babysit?.phase !== "watching") return { resolved: false };
        if (fix === undefined) {
          yield* updateWatching(threadId, (state) => [markDeclined(state, reviewThreadId), true]);
          return { resolved: false };
        }
        const resolved = yield* reviews.resolve(found.cwd, reviewThreadId).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (resolved) yield* recordResolved(threadId, reviewThreadId);
        return { resolved };
      });

    const recordRereview: BabysitShape["recordRereview"] = (threadId, head) =>
      updateWatching(threadId, (state) => [{ ...state, rereviewRequestedOn: head }, true]).pipe(
        Effect.asVoid,
      );

    for (const [queue, run] of [
      [due, deliver],
      [humanDue, deliverHuman],
    ] as const)
      yield* Queue.take(queue).pipe(
        Effect.flatMap((w) => Effect.exit(run(w).pipe(forThread(w.threadId)))),
        Effect.forever,
        Effect.forkScoped,
      );
    yield* publisher.observe({ onState, onRound }, { replay: true });
    yield* hub.serverEvents(Effect.succeed({ type: "threads.snapshot", threads: [] })).pipe(
      Stream.filter(
        upsertsChanging((t) =>
          JSON.stringify([t.parked, t.boundPr ?? null, t.extraPrs ?? null, t.babysit ?? null]),
        ),
      ),
      Stream.runForEach((event) =>
        event.type !== "thread.upsert"
          ? Effect.void
          : Effect.gen(function* () {
              const thread = yield* store.getThread(event.thread.id);
              if (thread.parked) yield* forgetTimers(thread.id);
              const bound = thread.boundPr;
              const wanted = new Set(
                thread.parked
                  ? []
                  : [
                      ...bindingsOf(thread).flatMap((each) =>
                        each.reviewMonitor === true
                          ? [reviewNoticeKey(each), humanReviewKey(each)]
                          : [],
                      ),
                      ...(bound !== undefined && thread.babysit?.phase === "watching"
                        ? [kickoffKey(bound)]
                        : []),
                    ],
              );
              yield* runtimes.dropNotices(
                thread.id,
                (key) => BABYSIT_KEYS.some((prefix) => key.startsWith(prefix)) && !wanted.has(key),
              );
            }).pipe(Effect.ignore),
      ),
      Effect.forkScoped,
    );

    return Babysit.of({
      setEnabled,
      setReviewMonitor,
      target,
      pushedFix,
      recordReply,
      recordResolved,
      recordRereview,
    });
  }),
);
