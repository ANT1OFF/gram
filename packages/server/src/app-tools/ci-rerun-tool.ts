import { AppToolError, type Thread, ThreadId } from "@gram/contracts";
import { ghApi, gitFailMsg, prHead, Proc, repoFromPrUrl } from "@gram/git";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ghThreadEnv } from "../embedding/github-relay.ts";
import { bindingsOf, type PrRef } from "../git/extra-prs.ts";
import { GitStatePublisher } from "../git/publisher.ts";
import { refuseOutOfReach } from "../git/repo-reach.ts";
import { explainOwnershipBlocker, workerPrOwnership } from "../git/worker-pr.ts";
import { isDelegated } from "../orchestration/rules.ts";
import { Orchestration } from "../orchestration/service.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { defineAppTool } from "./definition.ts";

const TOOL = "rerun_failed_jobs";

/** The orchestration event each rerun is recorded as; it is also what holds a head to one. */
export const CI_RERUN_EVENT = "ciRerun";

const REPO = /^[\w.-]+\/[\w.-]+$/;
const SHA = /^[0-9a-f]{40}$/;
const FAILED = new Set(["failure", "timed_out"]);

const Runs = Schema.Struct({
  workflow_runs: Schema.Array(
    Schema.Struct({
      id: Schema.Int,
      workflow_id: Schema.Int,
      head_sha: Schema.String,
      head_branch: Schema.NullOr(Schema.String),
      event: Schema.String,
      head_repository: Schema.NullOr(Schema.Struct({ full_name: Schema.String })),
      name: Schema.optionalKey(Schema.NullOr(Schema.String)),
      status: Schema.NullOr(Schema.String),
      conclusion: Schema.optionalKey(Schema.NullOr(Schema.String)),
      html_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});
const decodeRuns = Schema.decodeUnknownOption(Schema.fromJsonString(Runs));

const Recorded = Schema.Struct({
  repo: Schema.String,
  number: Schema.Number,
  head: Schema.String,
});
const decodeRecorded = Schema.decodeUnknownOption(Recorded);

interface FailedRun {
  readonly id: number;
  readonly name: string;
  readonly url?: string | undefined;
}

interface RerunTarget {
  readonly worker: Thread;
  readonly pr: PrRef;
  readonly head: string;
  readonly branch: string;
  readonly cwd: string;
  readonly runs: ReadonlyArray<FailedRun>;
}

const refuse = (message: string) => new AppToolError({ tool: TOOL, message });

const prText = (pr: PrRef) => `${pr.repo}#${pr.number}`;

const NAME_MAX = 100;

const onceText = (pr: PrRef, head: string) =>
  `Failed jobs on ${prText(pr)} were already rerun at head ${head.slice(0, 7)}; a head gets one rerun, so treat what fails now as real. A new push gets one of its own.`;

/**
 * `rerun_failed_jobs`: an orchestrator reruns the failed jobs of the CI on its own worker's PR,
 * with the user's own `gh`, for a worker whose machine may not. Gram finds the PR from the worker's
 * bindings and the runs from the PR's head itself, so nothing the caller sends reaches `gh` but a
 * thread id and a repo it must match. Each head gets one rerun: its `ciRerun` event is written
 * before the first POST, so a call cut off after GitHub took it still spends the head.
 */
export const makeCiRerunTool = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const proc = yield* Proc;
  const publisher = yield* GitStatePublisher;
  const orchestration = Option.getOrUndefined(yield* Effect.serviceOption(Orchestration));
  const inFlight = new Set<string>();

  const withGh = <A, E>(effect: Effect.Effect<A, E, Proc | ThreadStore>) =>
    effect.pipe(Effect.provideService(Proc, proc), Effect.provideService(ThreadStore, store));

  const ownWorker = (caller: ThreadId, threadId: string) =>
    Effect.gen(function* () {
      const self = yield* store.getThread(caller).pipe(Effect.mapError((e) => refuse(e.message)));
      const state =
        self.workspaceId === undefined
          ? undefined
          : yield* store.getWorkspace(self.workspaceId).pipe(Effect.orElseSucceed(() => undefined));
      if (self.role !== "orchestrator" || state === undefined)
        return yield* refuse(
          "Only an orchestrator reruns CI: ask yours for a rerun, then set a wake on your PR's checksSettled.",
        );
      const worker = yield* store
        .getThread(ThreadId.make(threadId))
        .pipe(Effect.mapError(() => refuse(`No thread ${threadId}.`)));
      if (
        worker.workspaceId !== self.workspaceId ||
        !isDelegated({ caller: self, target: worker, workspace: state.workspace })
      )
        return yield* refuse(`${threadId} isn't a worker you spawned in this workspace.`);
      return worker;
    });

  const prOf = (worker: Thread, repo: string | undefined) =>
    Effect.gen(function* () {
      const bound = bindingsOf(worker).map((each) => ({ repo: each.repo, number: each.number }));
      const badge = bound.length === 0 ? yield* publisher.badgeFor(worker) : undefined;
      const badgeRepo = badge === undefined ? undefined : repoFromPrUrl(badge.url);
      const all =
        bound.length > 0
          ? bound
          : badge === undefined || badgeRepo === undefined
            ? []
            : [{ repo: badgeRepo, number: badge.number }];
      const named =
        repo === undefined ? all : all.filter((pr) => pr.repo.toLowerCase() === repo.toLowerCase());
      if (named.length === 0)
        return yield* refuse(
          `“${worker.title}” has no pull request${repo === undefined ? "" : ` in ${repo}`}.`,
        );
      if (named.length > 1 && repo === undefined)
        return yield* refuse(
          `“${worker.title}” has several pull requests (${named.map(prText).join(", ")}); name its \`repo\`.`,
        );
      return named[0]!;
    });

  const alreadyRerun = (worker: Thread, pr: PrRef, head: string) =>
    worker.workspaceId === undefined
      ? Effect.succeed(false)
      : store.listOrchestrationEventsAfter(worker.workspaceId, 0, [CI_RERUN_EVENT]).pipe(
          Effect.map((events) =>
            events.some((event) =>
              Option.match(decodeRecorded(event.data), {
                onNone: () => false,
                onSome: (seen) =>
                  seen.repo.toLowerCase() === pr.repo.toLowerCase() &&
                  seen.number === pr.number &&
                  seen.head === head,
              }),
            ),
          ),
        );

  const headOf = (cwd: string, pr: PrRef) =>
    prHead(cwd, pr.number, pr.repo).pipe(
      Effect.provideService(Proc, proc),
      Effect.mapError((e) => refuse(e.message)),
      Effect.flatMap((view) =>
        view.headRefOid !== undefined && SHA.test(view.headRefOid)
          ? Effect.succeed(view.headRefOid)
          : Effect.fail(refuse(`Couldn't read the head of ${prText(pr)}.`)),
      ),
    );

  const failedRuns = (worker: Thread, cwd: string, pr: PrRef, head: string, branch: string) =>
    Effect.gen(function* () {
      const out = yield* ghApi(
        cwd,
        [
          "-X",
          "GET",
          `repos/${pr.repo}/actions/runs`,
          "-f",
          `head_sha=${head}`,
          "-f",
          "per_page=100",
        ],
        { env: ghThreadEnv(worker.id) },
      ).pipe(
        Effect.provideService(Proc, proc),
        Effect.mapError((e) => refuse(e.message)),
      );
      const decoded = out.status === 0 ? decodeRuns(out.stdout) : Option.none();
      if (Option.isNone(decoded))
        return yield* refuse(gitFailMsg(out, `Couldn't read the runs on ${prText(pr)}.`));
      const latest = new Map<string, (typeof decoded.value.workflow_runs)[number]>();
      for (const run of decoded.value.workflow_runs) {
        if (
          run.head_sha !== head ||
          run.head_branch !== branch ||
          run.head_repository?.full_name.toLowerCase() !== pr.repo.toLowerCase()
        )
          continue;
        const key = `${run.workflow_id} ${run.event}`;
        const seen = latest.get(key);
        if (seen === undefined || run.id > seen.id) latest.set(key, run);
      }
      const runs = [...latest.values()];
      const running = runs.find((run) => run.status !== "completed");
      if (running !== undefined)
        return yield* refuse(
          `${running.name ?? `Run ${running.id}`} on ${prText(pr)} is still running; set a wake on checksSettled (schedule_wake onPr) and call again then.`,
        );
      const failed = runs
        .filter((run) => FAILED.has(run.conclusion ?? ""))
        .map((run) => ({
          id: run.id,
          name: (run.name ?? `run ${run.id}`).slice(0, NAME_MAX),
          ...(run.html_url == null ? {} : { url: run.html_url }),
        }));
      if (failed.length === 0)
        return yield* refuse(
          `No run failed on ${prText(pr)} at head ${head.slice(0, 7)}: nothing to rerun.`,
        );
      return failed;
    });

  const targetOf = (caller: ThreadId, threadId: string, repo: string | undefined) =>
    Effect.gen(function* () {
      if (repo !== undefined && !REPO.test(repo))
        return yield* refuse("Name `repo` as owner/repo.");
      const worker = yield* ownWorker(caller, threadId);
      const pr = yield* prOf(worker, repo);
      yield* refuseOutOfReach(TOOL, store, caller, { repos: [pr.repo] }).pipe(
        Effect.provideService(Proc, proc),
      );
      const owned = yield* withGh(workerPrOwnership(worker, pr.repo, pr.number));
      if (typeof owned === "string")
        return yield* refuse(
          `Gram couldn't confirm ${prText(pr)} is “${worker.title}”'s own: ${explainOwnershipBlocker(owned).reason}.`,
        );
      const head = yield* headOf(owned.path, pr);
      if (yield* alreadyRerun(worker, pr, head)) return yield* refuse(onceText(pr, head));
      const runs = yield* failedRuns(worker, owned.path, pr, head, owned.branch);
      return {
        worker,
        pr,
        head,
        branch: owned.branch,
        cwd: owned.path,
        runs,
      } satisfies RerunTarget;
    });

  const delegated = (caller: ThreadId, worker: Thread) =>
    orchestration === undefined
      ? Effect.succeed(false)
      : orchestration.fullAutonomyAllows(caller, worker.id);

  const rerunFailed = (caller: ThreadId, target: RerunTarget, carded: boolean | undefined) =>
    Effect.gen(function* () {
      const { worker, pr, head, cwd } = target;
      if (carded === false && !(yield* delegated(caller, worker)))
        return yield* refuse(
          "Pushes and merges are no longer set to Allow for this rerun (the workspace was paused or its setting changed); call again.",
        );
      if ((yield* headOf(cwd, pr)) !== head)
        return yield* refuse(`${prText(pr)} has a new head since; call again for it.`);
      if (yield* alreadyRerun(worker, pr, head)) return yield* refuse(onceText(pr, head));
      if (worker.workspaceId === undefined)
        return yield* refuse(`“${worker.title}” is no longer in a workspace.`);
      yield* store.appendOrchestrationEvent(worker.workspaceId, {
        at: yield* Clock.currentTimeMillis,
        kind: CI_RERUN_EVENT,
        data: {
          threadId: worker.id,
          by: caller,
          repo: pr.repo,
          number: pr.number,
          head,
          runs: target.runs,
        },
      });
      const rerun: Array<FailedRun> = [];
      const refused: Array<string> = [];
      for (const run of target.runs) {
        const out = yield* ghApi(
          cwd,
          ["-X", "POST", `repos/${pr.repo}/actions/runs/${run.id}/rerun-failed-jobs`],
          { env: ghThreadEnv(worker.id) },
        ).pipe(
          Effect.provideService(Proc, proc),
          Effect.catch((e) =>
            Effect.succeed({ status: 1, stdout: "", stderr: e.message, truncated: false }),
          ),
        );
        if (out.status === 0) rerun.push(run);
        else refused.push(`${run.name}: ${gitFailMsg(out, "GitHub refused the rerun")}`);
      }
      if (rerun.length === 0)
        return yield* refuse(
          `${refused.join("; ")}. This head's one rerun is spent all the same, since a rerun may have started.`,
        );
      return {
        rerun: rerun.map(({ id, name, url }) => ({
          id,
          name,
          ...(url === undefined ? {} : { url }),
        })),
        pr: prText(pr),
        head,
        ...(refused.length === 0 ? {} : { refused }),
        next: `Tell “${worker.title}” its checks are running again; this head gets no other rerun.`,
      };
    });

  return defineAppTool({
    descriptor: {
      name: TOOL,
      class: "outward",
      description:
        "Rerun failed CI jobs on your worker's (`threadId`) pull request head (`repo` if several): once per head, after its runs settle.",
    },
    input: Schema.Struct({
      threadId: Schema.NonEmptyString,
      repo: Schema.optionalKey(Schema.String),
    }),
    audience: ["orchestrator"],
    resolve: (caller, { threadId, repo }) => targetOf(caller, threadId, repo),
    approvalRequiresResolvedTarget: true,
    delegatedAtFullAutonomy: (caller, _input, target: RerunTarget) =>
      delegated(caller, target.worker),
    title: () => Effect.succeed("Rerun failed CI jobs?"),
    describe: (_caller, target: RerunTarget) =>
      Effect.succeed(
        `Rerun the failed jobs of ${target.runs.map((run) => run.name).join(", ")} on ${prText(target.pr)} (head ${target.head.slice(0, 7)}), for “${target.worker.title}”`,
      ),
    decision: (_caller, target: RerunTarget) => ({
      action: "workflow.run",
      detail: {
        repo: target.pr.repo,
        number: target.pr.number,
        head: target.head,
        runs: target.runs.map((run) => run.id),
        failedJobsOnly: true,
        threadId: target.worker.id,
      },
    }),
    handle: (caller, target: RerunTarget, { carded }) => {
      const key = `${prText(target.pr).toLowerCase()}@${target.head}`;
      return Effect.acquireUseRelease(
        Effect.suspend(() => {
          if (inFlight.has(key)) return Effect.fail(refuse(onceText(target.pr, target.head)));
          inFlight.add(key);
          return Effect.void;
        }),
        () => rerunFailed(caller, target, carded),
        () => Effect.sync(() => void inFlight.delete(key)),
      );
    },
  });
});
