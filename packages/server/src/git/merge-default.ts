import { mergesWhenReadyByDefault, type PrStatus, type Thread } from "@gram/contracts";
import * as Predicate from "effect/Predicate";
import { gh } from "@gram/git";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import { ServerConfig } from "../config.ts";
import { actionGuard, ActionRefused } from "../embedding/guard.ts";
import { forThread } from "../embedding/gh-thread.ts";
import { EventHub } from "../events/event-hub.ts";
import { Orchestration } from "../orchestration/service.ts";
import { creationScope } from "../persistence/pr-creations.ts";
import { MergeDecisionAtStake } from "../persistence/pr-merge-decisions.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { isBadgeOf, type PrRef } from "./extra-prs.ts";
import { MergeWhenReady } from "./merge-when-ready.ts";
import { GitStatePublisher } from "./publisher.ts";
import { workerPrOwnership } from "./worker-pr.ts";

export const mergeHoldOf = (reason: string | undefined) =>
  reason?.trim() ? { mergeHold: { reason: reason.trim() } } : {};

const timestamp = (value: unknown) => {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value.replace("Z", ".000Z")
    ? ms
    : NaN;
};

export const liveCreation = (
  stdout: string,
  pr: PrRef,
  branch: string,
  head: string,
  started: number,
  recorded: number,
) => {
  let view: unknown;
  try {
    view = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!Predicate.isObject(view)) return undefined;
  const created = timestamp(view["createdAt"]);
  const updated = timestamp(view["updatedAt"]);
  const base = view["baseRefName"];
  const owner = view["headRepositoryOwner"];
  const repo = view["headRepository"];
  const url = view["url"];
  if (
    view["number"] !== pr.number ||
    typeof url !== "string" ||
    url.toLowerCase() !== `https://github.com/${pr.repo.toLowerCase()}/pull/${pr.number}` ||
    !Predicate.isObject(owner) ||
    typeof owner["login"] !== "string" ||
    !Predicate.isObject(repo) ||
    typeof repo["name"] !== "string" ||
    `${owner["login"]}/${repo["name"]}`.toLowerCase() !== pr.repo.toLowerCase() ||
    view["headRefName"] !== branch ||
    view["headRefOid"] !== head ||
    typeof base !== "string" ||
    !base ||
    view["state"] !== "OPEN" ||
    view["isDraft"] !== false ||
    view["isCrossRepository"] !== false ||
    !(
      created >= Math.floor(started / 1000) * 1000 &&
      created <= recorded &&
      updated >= created &&
      updated <= Date.now()
    )
  )
    return undefined;
  return { head, base, fromFork: false };
};

export const observeDefault = (thread: Thread, badge: PrStatus | undefined) =>
  Effect.gen(function* () {
    const pr = thread.boundPr;
    const scope = creationScope(thread);
    if (
      !scope ||
      !pr ||
      pr.mergeWhenReady ||
      !badge ||
      !isBadgeOf(badge, pr) ||
      badge.state !== "OPEN" ||
      badge.isDraft !== false ||
      badge.stale !== undefined ||
      !badge.headRefOid ||
      thread.spawnedBy?.mergeHold
    )
      return;
    const store = yield* ThreadStore;
    const workspace = yield* store.getWorkspace(scope.workspace);
    if (!mergesWhenReadyByDefault(workspace.charter)) return;
    const attempt = yield* store.takeDefaultAttempt(thread.id, pr);
    if (!attempt || attempt.scope !== JSON.stringify(scope)) return;
    const orchestration = yield* Orchestration;
    if (!(yield* orchestration.fullAutonomyAllows(scope.orchestrator, thread.id))) return;
    const read = gh(
      scope.checkout,
      [
        "pr",
        "view",
        String(pr.number),
        "--repo",
        pr.repo,
        "--json",
        "number,url,headRefName,headRefOid,baseRefName,state,isDraft,isCrossRepository,headRepository,headRepositoryOwner,createdAt,updatedAt",
      ],
      { timeoutMs: 15000 },
    );
    const out = yield* read;
    if (out.status !== 0 || out.truncated) return;
    const live = liveCreation(
      out.stdout,
      pr,
      scope.branch,
      badge.headRefOid,
      attempt.started,
      attempt.recorded,
    );
    if (!live) return;
    const ownership = yield* workerPrOwnership(thread, pr.repo, pr.number, live.head);
    if (typeof ownership === "string" || ownership.branch !== scope.branch) return;
    const guard = yield* actionGuard;
    const { repo, number } = pr;
    const decided = yield* guard(
      scope.orchestrator,
      {
        action: "pr.merge",
        initiator: "agent",
        detail: { repo, number, method: "squash", threadId: thread.id, ...live },
      },
      Effect.fail(
        new ActionRefused({ message: "A default merge cannot ask for approval.", undecided: true }),
      ),
    ).pipe(
      Effect.provideService(MergeDecisionAtStake, {
        pr: { repo, number, owner: thread.id },
        decliner: "host",
        defaultAttempt: attempt.nonce,
      }),
    );
    if (decided) {
      const fresh = yield* read;
      if (
        fresh.status !== 0 ||
        fresh.truncated ||
        liveCreation(fresh.stdout, pr, scope.branch, live.head, attempt.started, attempt.recorded)
          ?.base !== live.base
      )
        return;
      const stillOwned = yield* workerPrOwnership(thread, repo, number, live.head);
      if (typeof stillOwned === "string" || stillOwned.branch !== scope.branch) return;
    }
    const engine = yield* MergeWhenReady;
    const hub = yield* EventHub;
    yield* engine.mutate(
      thread.id,
      store
        .armDefault(thread.id, pr, attempt)
        .pipe(
          Effect.tap((written) =>
            written ? hub.publish({ type: "thread.upsert", thread: written }) : Effect.void,
          ),
        ),
      pr,
    );
  }).pipe(forThread(thread.id));

export const MergeDefaultLive = Layer.effectDiscard(
  Effect.gen(function* () {
    if ((yield* ServerConfig).mergeUnavailable !== undefined) return;
    const publisher = yield* GitStatePublisher;
    const arming = yield* FiberMap.make<string>();
    const run = yield* Effect.context<Effect.Services<ReturnType<typeof observeDefault>>>();
    yield* publisher.observe(
      {
        onState: (thread, state) =>
          !thread.spawnedBy || !thread.boundPr || thread.boundPr.mergeWhenReady || !state.pr
            ? Effect.void
            : FiberMap.run(
                arming,
                `${thread.id}/${thread.boundPr.repo}/${thread.boundPr.number}`,
                observeDefault(thread, state.pr).pipe(
                  Effect.provide(run),
                  Effect.catchCause(() => Effect.logDebug("Skipped default merge")),
                ),
                { onlyIfMissing: true },
              ).pipe(Effect.asVoid),
        onRound: () => Effect.void,
      },
      { replay: true },
    );
  }),
);
