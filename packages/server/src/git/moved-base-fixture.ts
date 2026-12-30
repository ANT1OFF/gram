import { DEFAULT_CHARTER, WorkspaceId, type PrStatus, type ThreadId } from "@gram/contracts";
import { Pr, Proc, ProcTimeout } from "@gram/git";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThreadStore } from "../persistence/thread-store.ts";
import { captureLogs } from "@gram/agents/testing/logs";
import { RuntimeTestLayer } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { LocalChecks, LOCAL_CHECK_ISOLATION, type LocalCheck } from "./local-checks.ts";
import type { EventHub } from "../events/event-hub.ts";
import { type MergeFreezes, MergeFreezesNone } from "./merge-freezes.ts";
import { MergeRecheckMs, MergeWhenReady, MergeWhenReadyLive } from "./merge-when-ready.ts";
import { GitRefresh } from "./platform.ts";
import { GitStatePublisher } from "./publisher.ts";

export const RECORDED = "e".repeat(40);
export const headOf = (number: number) => String(number).repeat(40);
export const tipAfter = (merges: number) =>
  merges === 0 ? RECORDED : String.fromCharCode(0x60 + merges).repeat(40);

const badgeOf = (number: number, tip: string): PrStatus => ({
  number,
  state: "OPEN",
  url: `https://github.com/example/project/pull/${number}`,
  title: `PR ${number}`,
  isDraft: false,
  checks: "none",
  headMatches: true,
  aheadOfPr: false,
  headRefOid: headOf(number),
  baseRefOid: RECORDED,
  baseTipOid: tip,
  baseRef: "main",
  headRef: `feat/${number}`,
  mergeState: "CLEAN",
});

const record = (head: string, base: string, status: LocalCheck["status"]): LocalCheck => ({
  head,
  base,
  tree: "d".repeat(40),
  status,
  command: "invented-check",
  isolation: LOCAL_CHECK_ISOLATION,
  startedAt: 1,
  ...(status === "running" ? {} : { finishedAt: 2 }),
  host: "invented",
});

const ok = (stdout = "") => ({ status: 0, stdout, stderr: "", truncated: false });

type LaunchFate =
  | "lost-applied"
  | "lost-unapplied"
  | "reset-applied"
  | "refused"
  | "hung-applied"
  | "queued"
  | { readonly says: string; readonly lands?: true };

interface Options {
  readonly numbers: ReadonlyArray<number>;
  readonly passed?: ReadonlyArray<readonly [number, string]>;
  readonly outcome?: (head: string, base: string) => "passed" | "failed";
  readonly stuckTip?: boolean;
  readonly launch?: (nth: number) => LaunchFate | undefined;
  readonly stateRead?: () => string;
  readonly headRead?: () => string;
  readonly branchTip?: () => string | undefined;
  readonly branchRead?: () => Effect.Effect<void>;
  readonly recheckMs?: number;
  readonly readMs?: number;
  readonly checkNow?: () => number;
  readonly unreadable?: (number: number) => boolean;
  readonly compareRead?: () => string | undefined;
  readonly commitFails?: boolean;
  readonly lagging?: () => boolean;
}

const orderOf = (oid: string) => [0, 1, 2, 3, 4].findIndex((merges) => tipAfter(merges) === oid);
const compared = (range: string) => {
  const [commit, tip] = range.split("/compare/")[1]!.split("...");
  const ahead = orderOf(tip!) - orderOf(commit!);
  return ahead === 0 ? "identical" : ahead > 0 ? "ahead" : "behind";
};

/** Armed PRs of one repository under solo, in a GitHub and a check runner that these tests drive. */
export const scenario = <E, R>(
  options: Options,
  body: (world: {
    readonly service: MergeWhenReady["Service"];
    readonly restart: Effect.Effect<MergeWhenReady["Service"]>;
    readonly store: ThreadStore["Service"];
    readonly threads: ReadonlyArray<ThreadId>;
    readonly merged: ReadonlyArray<number>;
    readonly launches: ReadonlyArray<number>;
    readonly moveTip: () => void;
    readonly ensured: ReadonlyArray<readonly [string, string]>;
    readonly mostAtOnce: () => number;
    readonly notices: () => Effect.Effect<ReadonlyArray<string>>;
    readonly finish: (head: string, base: string) => Effect.Effect<void>;
    readonly running: () => ReadonlyArray<string>;
    readonly tip: () => string;
  }) => Effect.Effect<void, E, R>,
) =>
  Effect.gen(function* () {
    const dirs = options.numbers.map(() => mkdtempSync(join(tmpdir(), "gram-moved-base-")));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }))),
    );
    let merges = 0;
    const tip = () => tipAfter(merges);
    const merged: Array<number> = [];
    const launches: Array<number> = [];
    const shown = (number: number) =>
      merged.includes(number) && options.lagging?.() !== true ? "MERGED" : "OPEN";
    const landedAs = new Map<number, number>();
    const proc = Layer.succeed(Proc, {
      run: (_bin, args) =>
        Effect.suspend(() => {
          const number = Number(args[2]);
          if (args.includes("mergeCommit"))
            return Effect.succeed({
              ...ok(JSON.stringify({ mergeCommit: { oid: tipAfter(landedAs.get(number) ?? 0) } })),
              status: options.commitFails === true ? 1 : 0,
            });
          if (args[1]?.includes("/compare/")) {
            const status =
              options.compareRead === undefined ? compared(args[1]) : options.compareRead();
            return Effect.succeed(
              status === undefined ? { ...ok("ahead"), status: 1 } : ok(status),
            );
          }
          if (args[0] === "pr" && args[1] === "view")
            return Effect.succeed(
              ok(
                args.includes("state,headRefOid")
                  ? JSON.stringify({
                      state: options.stateRead?.() ?? shown(number),
                      headRefOid: options.headRead?.() ?? headOf(number),
                    })
                  : (options.stateRead?.() ?? shown(number)),
              ),
            );
          if (args[0] === "api" && args[1]?.includes("/branches/"))
            return Effect.succeed(
              options.branchTip !== undefined && options.branchTip() === undefined
                ? { ...ok(), status: 1 }
                : ok(JSON.stringify({ commit: { sha: options.branchTip?.() ?? tip() } })),
            ).pipe(Effect.tap(() => options.branchRead?.() ?? Effect.void));

          if (args[0] !== "pr" || args[1] !== "merge") return Effect.succeed(ok());
          launches.push(number);
          const fate = options.launch?.(launches.length);
          if (typeof fate === "object" && fate.lands === true) {
            merged.push(number);
            landedAs.set(number, ++merges);
          }
          if (typeof fate === "object")
            return Effect.succeed({ ...ok(), status: 1, stderr: `${fate.says}\n` });
          if (fate !== "lost-unapplied" && fate !== "refused" && fate !== "queued") {
            merged.push(number);
            if (options.stuckTip !== true) landedAs.set(number, ++merges);
          }
          if (fate === "hung-applied") return Effect.never;
          if (fate === "lost-applied" || fate === "lost-unapplied")
            return Effect.fail(new ProcTimeout({ bin: "gh", message: "invented: timed out" }));
          return Effect.succeed(
            fate === "reset-applied" || fate === "refused"
              ? {
                  ...ok(),
                  status: 1,
                  stderr:
                    fate === "refused"
                      ? "GraphQL: Pull Request is not mergeable (mergePullRequest)"
                      : "invented: gh failed",
                }
              : ok(),
          );
        }),
    });
    const current = (number: number): PrStatus => ({
      ...badgeOf(number, tip()),
      state: shown(number),
    });
    const provider = Layer.succeed(Pr, {
      status: (_cwd: string, bound?: { readonly number: number }) =>
        options.unreadable?.(bound!.number) === true
          ? Effect.fail({ message: "invented: GitHub unreachable" })
          : Effect.sleep(Duration.millis(options.readMs ?? 0)).pipe(
              Effect.map(() => current(bound!.number)),
            ),
    } as unknown as Pr["Service"]);
    const records = new Map<string, LocalCheck>();
    for (const [number, base] of options.passed ?? [])
      records.set(`${headOf(number)}:${base}`, record(headOf(number), base, "passed"));
    const listeners = new Map<string, Array<(check: LocalCheck) => Effect.Effect<void>>>();
    const ensured: Array<readonly [string, string]> = [];
    let mostAtOnce = 0;
    const checks = Layer.succeed(LocalChecks, {
      cancel: () => Effect.succeed([]),
      configuration: () =>
        Effect.succeed({
          project: "invented",
          config: { isolation: LOCAL_CHECK_ISOLATION, command: "invented-check" },
          reason: "local check configured for invented",
        }),
      lookup: (_dir, head, base) => Effect.sync(() => records.get(`${head}:${base}`)),
      ensure: (_dir, head, base, { onDone, after }) =>
        Effect.sync(() => {
          const key = `${head}:${base}`;
          const known = records.get(key);
          if (known?.status === "running") listeners.get(key)!.push(onDone);
          if (
            known !== undefined &&
            !(known.status === "passed" && after !== undefined && known.startedAt <= after)
          )
            return known;
          ensured.push([head, base]);
          const running = {
            ...record(head, base, "running"),
            startedAt: Math.max(options.checkNow?.() ?? Date.now(), (after ?? 0) + 1),
          };
          records.set(key, running);
          listeners.set(key, [onDone]);
          mostAtOnce = Math.max(mostAtOnce, listeners.size);
          return running;
        }),
      latest: () => undefined,
      sweep: Effect.succeed({ records: 0, logs: 0, logBytes: 0, work: 0, collected: 0, repos: 0 }),
    });
    const publisher = Layer.succeed(GitStatePublisher, {
      badgeFor: (thread) =>
        Effect.sync(() =>
          thread.boundPr === undefined ? undefined : current(thread.boundPr.number),
        ),
      stateFor: () => Effect.succeed(undefined),
      extraBadgesFor: () => Effect.succeed([]),
      watchPrs: () => Effect.void,
      watchedBadge: () => Effect.succeed(undefined),
      lookupPr: () => Effect.succeed(Option.none()),
      stateForThread: () => Effect.succeed(undefined),
      refresh: () => Effect.void,
      reconcile: () => Effect.void,
      checksRead: () => Effect.void,
      sweep: Effect.void,
      sync: Effect.void,
      hold: () => Effect.succeed(Effect.void),
      observe: () => Effect.void,
    });
    const layer = MergeWhenReadyLive.pipe(
      Layer.provideMerge(MergeFreezesNone),
      Layer.provideMerge(provider),
      Layer.provideMerge(proc),
      Layer.provideMerge(publisher),
      Layer.provideMerge(checks),
      Layer.provideMerge(GitRefresh.layer),
      Layer.provideMerge(Layer.succeed(MergeRecheckMs, options.recheckMs ?? 20)),
      Layer.provideMerge(RuntimeTestLayer),
      Layer.provideMerge(captureLogs({ printWarnings: false }).layer),
    );
    yield* Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const store = yield* ThreadStore;
      const threads: Array<ThreadId> = [];
      for (const [index, number] of options.numbers.entries()) {
        const thread = yield* runtimes.create({
          projectRoot: dirs[index]!,
          checkout: { kind: "main", path: dirs[index]! },
        });
        yield* Effect.addFinalizer(() => runtimes.close(thread.id).pipe(Effect.ignore));
        const workspaceId = Schema.decodeUnknownSync(WorkspaceId)(`moved-base-${number}`);
        yield* store.putWorkspace({
          workspace: {
            id: workspaceId,
            name: `Workspace ${number}`,
            projectIds: [thread.projectId],
            homeProjectId: thread.projectId,
            createdAt: 1,
          },
          charter: { ...DEFAULT_CHARTER, mergeReviewPolicy: "solo" },
        });
        yield* runtimes.updateThread(thread.id, (t) => ({
          ...t,
          workspaceId,
          boundPr: {
            repo: "example/project",
            number,
            monitor: true,
            mergeWhenReady: {
              method: "squash",
              allowedBy: "user",
              approved: { head: headOf(number), baseRef: "main", fork: false },
              setAt: index + 1,
            },
          },
        }));
        threads.push(thread.id);
      }
      const service = yield* MergeWhenReady;
      const scope = yield* Effect.scope;
      const restartContext = yield* Effect.context<
        | ThreadStore
        | ThreadRuntimes
        | GitStatePublisher
        | EventHub
        | Proc
        | Pr
        | GitRefresh
        | MergeFreezes
      >();
      yield* body({
        service,
        restart: Effect.map(
          Layer.buildWithScope(Layer.fresh(MergeWhenReadyLive), scope).pipe(
            Effect.provide(restartContext),
          ),
          (context) => Context.get(context, MergeWhenReady),
        ),
        store,
        threads,
        merged,
        launches,
        moveTip: () => {
          merges++;
        },
        ensured,
        mostAtOnce: () => mostAtOnce,
        tip,
        running: () => [...listeners.keys()],
        notices: () =>
          Effect.gen(function* () {
            const texts: Array<string> = [];
            for (const id of threads)
              for (const message of yield* store.listMessages(id))
                texts.push(JSON.stringify(message));
            return texts;
          }),
        finish: (head, base) =>
          Effect.gen(function* () {
            const key = `${head}:${base}`;
            const ended = {
              ...record(head, base, options.outcome?.(head, base) ?? "passed"),
              startedAt: records.get(key)?.startedAt ?? 1,
            };
            records.set(key, ended);
            const waiting = listeners.get(key) ?? [];
            listeners.delete(key);
            for (const done of waiting) yield* done(ended);
          }),
      });
    }).pipe(Effect.scoped, Effect.provide(layer));
  }).pipe(Effect.scoped);

/** What the real `gh` prints of a merge its server answered with `status` and `body`. */
export const answered = (status: number, body: object) =>
  `non-200 OK status code: ${status} Invented body: ${JSON.stringify(JSON.stringify(body))}`;
