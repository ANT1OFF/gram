import { describe, expect, it } from "@effect/vitest";
import type { PrStatus } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ciDiffArgs, DOCUMENTATION_POLICY } from "./ci-policy.ts";
import { mergeCiForLaunch, verifyMergeCi, withLaunchCi } from "./merge-ci.ts";
import { Proc } from "./proc.ts";

const base = "a".repeat(40);
const head = "b".repeat(40);
const merge = "c".repeat(40);
const badge: PrStatus = {
  number: 1,
  state: "OPEN",
  url: "https://github.com/example/project/pull/1",
  title: "Prose",
  isDraft: false,
  checks: "passing",
  headMatches: true,
  aheadOfPr: false,
  headRefOid: head,
  baseRefOid: base,
  headRef: "prose",
};
const policy = {
  documentationPolicy: DOCUMENTATION_POLICY,
  workflows: [
    {
      path: ".github/workflows/check.yml",
      event: "pull_request",
      jobs: ["classify", "qualification", "check", "subscription-smoke"],
      docsJobs: ["classify", "qualification", "docs"],
    },
  ],
};
const diff = (path: string) => `:100644 100644 ${base} ${head} M\0${path}\0`;
const run = (id = 10, attempt = 1, status = "completed") => ({
  id,
  run_attempt: attempt,
  head_sha: head,
  head_branch: "prose",
  path: ".github/workflows/check.yml",
  event: "pull_request",
  status,
  conclusion: status === "completed" ? "success" : null,
  head_repository: { full_name: "example/project" },
  pull_requests: [
    {
      number: 1,
      base: { ref: "main", repo: { url: "https://api.github.com/repos/example/project" } },
    },
  ],
});
const job = (name: string, conclusion = "success", more = {}) => ({
  id: name === "docs" ? 100 : 100 + name.length,
  name,
  conclusion,
  status: "completed",
  head_sha: head,
  run_id: 10,
  run_attempt: 1,
  steps:
    name === "docs"
      ? [
          {
            name: `docs-source [base=${base} head=${head} merge=${merge}]`,
            number: 2,
            status: "completed",
            conclusion: "success",
          },
        ]
      : [],
  ...more,
});

describe("documentation lane at the independent merge gate", () => {
  for (const scenario of [
    "docs",
    "runtime disguised as docs",
    "policy edit",
    "empty diff",
    "truncated diff",
    "diff error",
    "diff command failure",
    "missing docs job",
    "skipped docs job",
    "skipped qualification",
    "wrong head",
    "wrong attempt",
    "new queued run",
    "new rerun",
    "old policy",
    "full",
    "truncated jobs",
    "duplicate red docs job",
  ] as const) {
    it.effect(scenario, () =>
      Effect.gen(function* () {
        const calls: string[][] = [];
        const layer = Layer.succeed(Proc, {
          run: (bin, args) => {
            calls.push([...args]);
            if (bin === "git") {
              expect(args).toEqual(ciDiffArgs(base, head));
              if (scenario === "diff error") return Effect.die(new Error("missing objects"));
              return Effect.succeed({
                status: scenario === "diff command failure" ? 1 : 0,
                stderr: "",
                truncated: scenario === "truncated diff",
                stdout:
                  scenario === "empty diff"
                    ? ""
                    : diff(
                        scenario === "runtime disguised as docs"
                          ? "runtime.ts"
                          : scenario === "policy edit"
                            ? ".gram/merge-ci.json"
                            : "README.md",
                      ),
              });
            }
            let body: unknown;
            if (args.some((arg) => arg.startsWith("ref="))) {
              expect(args).toContain(`ref=${base}:.gram/merge-ci.json`);
              body = {
                data: {
                  repository: {
                    object: {
                      __typename: "Blob",
                      text: JSON.stringify(
                        scenario === "old policy"
                          ? {
                              workflows: policy.workflows.map(
                                ({ docsJobs: _docs, ...workflow }) => workflow,
                              ),
                            }
                          : policy,
                      ),
                    },
                  },
                },
              };
            } else if (args[1]?.includes("actions/runs?")) {
              const runs =
                scenario === "new queued run"
                  ? [run(), run(11, 1, "queued")]
                  : scenario === "new rerun"
                    ? [run(10, 2)]
                    : [run()];
              body = { total_count: runs.length, workflow_runs: runs };
            } else if (args[1]?.includes("/git/commits/")) {
              body = { sha: merge, parents: [{ sha: base }, { sha: head }] };
            } else if (args[1]?.includes("/pulls/")) {
              body = {
                number: 1,
                state: "open",
                base: { sha: base },
                head: { sha: head, ref: "prose", repo: { full_name: "example/project" } },
              };
            } else {
              expect(args[1]).toContain(
                scenario === "new rerun" ? "/attempts/2/jobs" : "/attempts/1/jobs",
              );
              let jobs = [
                job("classify"),
                job("qualification"),
                job("docs"),
                job("check", "skipped"),
                job("subscription-smoke", "skipped"),
              ];
              if (scenario === "full")
                jobs = [
                  job("classify"),
                  job("qualification"),
                  job("docs", "skipped"),
                  job("check"),
                  job("subscription-smoke"),
                ];
              if (scenario === "missing docs job") jobs = jobs.filter((j) => j.name !== "docs");
              if (scenario === "skipped docs job") jobs[2] = job("docs", "skipped");
              if (scenario === "skipped qualification") jobs[1] = job("qualification", "skipped");
              if (scenario === "wrong head") jobs[2] = job("docs", "success", { head_sha: base });
              if (scenario === "wrong attempt")
                jobs[2] = job("docs", "success", { run_attempt: 2 });
              if (scenario === "duplicate red docs job") jobs.push(job("docs", "failure"));
              body = { total_count: jobs.length + (scenario === "truncated jobs" ? 1 : 0), jobs };
            }
            return Effect.succeed({
              status: 0,
              stdout: JSON.stringify(body),
              stderr: "",
              truncated: false,
            });
          },
        });
        const result = yield* verifyMergeCi("/repo", "example/project", badge).pipe(
          Effect.result,
          Effect.provide(layer),
        );
        if (scenario === "docs" || scenario === "full")
          expect(result).toMatchObject({ _tag: "Success", success: "passing" });
        else expect(result).not.toMatchObject({ _tag: "Success", success: "passing" });
        if (scenario === "old policy")
          expect(calls.some((args) => args.includes("diff"))).toBe(false);
      }),
    );
  }
  it.effect(
    "allows actual full application qualification when diff objects are unavailable",
    () => {
      const layer = Layer.succeed(Proc, {
        run: (bin, args) => {
          let body: unknown;
          if (bin === "git")
            return Effect.succeed({
              status: 1,
              stdout: "",
              stderr: "missing objects",
              truncated: false,
            });
          if (args.some((arg) => arg.startsWith("ref=")))
            body = { data: { repository: { object: { text: JSON.stringify(policy) } } } };
          else if (args[1]?.includes("actions/runs?"))
            body = { total_count: 1, workflow_runs: [run()] };
          else
            body = {
              total_count: 5,
              jobs: [
                job("classify"),
                job("qualification"),
                job("check"),
                job("subscription-smoke"),
                job("docs", "skipped"),
              ],
            };
          return Effect.succeed({
            status: 0,
            stdout: JSON.stringify(body),
            stderr: "",
            truncated: false,
          });
        },
      });
      return verifyMergeCi("/repo", "example/project", badge).pipe(
        Effect.provide(layer),
        Effect.map((value) => expect(value).toBe("passing")),
      );
    },
  );
});

/** A Proc answering with `declared` as the base's policy and `jobs` in a run of `status`. */
const github = (
  declared: object,
  jobs: ReadonlyArray<ReturnType<typeof job>>,
  runStatus = "completed",
  calls: string[][] = [],
  changed?: string,
  runConclusion?: string,
  latest: { readonly head?: string; readonly baseRef?: string; readonly tip?: string } = {},
) => {
  const answer = githubAnswer(declared, jobs, runStatus, runConclusion, latest);
  return Layer.succeed(Proc, {
    run: (bin, args) => {
      calls.push([...args]);
      if (bin === "git" && changed !== undefined)
        return Effect.succeed({ status: 0, stdout: diff(changed), stderr: "", truncated: false });
      return answer(args);
    },
  });
};

/** GitHub's answer to `args`, as `github` gives it. */
const githubAnswer =
  (
    declared: object,
    jobs: ReadonlyArray<ReturnType<typeof job>>,
    runStatus = "completed",
    runConclusion?: string,
    latest: { readonly head?: string; readonly baseRef?: string; readonly tip?: string } = {},
  ) =>
  (args: ReadonlyArray<string>) => {
    let body: unknown;
    if (args.some((arg) => arg.startsWith("ref="))) {
      expect(args).toContain(`ref=${base}:.gram/merge-ci.json`);
      body = { data: { repository: { object: { text: JSON.stringify(declared) } } } };
    } else if (args[1]?.includes("actions/runs?"))
      body = {
        total_count: 1,
        workflow_runs: [
          {
            ...run(10, 1, runStatus),
            ...(runConclusion === undefined ? {} : { conclusion: runConclusion }),
          },
        ],
      };
    else if (args[1]?.endsWith("/pulls/1"))
      body = {
        number: 1,
        state: "open",
        head: { sha: latest.head ?? head, ref: "prose" },
        base: { ref: latest.baseRef ?? "main", sha: base },
      };
    else if (args[1]?.includes("/git/ref/heads/")) body = { object: { sha: latest.tip ?? base } };
    else body = { total_count: jobs.length, jobs };
    return Effect.succeed({
      status: 0,
      stdout: JSON.stringify(body),
      stderr: "",
      truncated: false,
    });
  };
const running = (name: string) => job(name, null as never, { status: "in_progress" });

describe("a local check of the head at the merge launch", () => {
  const e2e = ["e2e 1/2", "e2e 2/2"];
  const always = {
    ...policy,
    workflows: policy.workflows.map((workflow) => ({ ...workflow, alwaysJobs: e2e })),
  };

  it.effect("reads the policy at the base branch's tip, not the PR's recorded base", () =>
    Effect.gen(function* () {
      const tip = "e".repeat(40);
      const calls: string[][] = [];
      const moved = { ...badge, baseTipOid: tip };
      yield* mergeCiForLaunch("/repo", "example/project", moved, head).pipe(
        Effect.provide(
          Layer.succeed(Proc, {
            run: (_bin, args) =>
              Effect.sync(() => {
                calls.push([...args]);
                return {
                  status: 0,
                  stdout: JSON.stringify({ data: { repository: { object: null } } }),
                  stderr: "",
                  truncated: false,
                };
              }),
          }),
        ),
      );
      expect(calls.flat()).toContain(`ref=${tip}:.gram/merge-ci.json`);
    }),
  );

  it.effect("stands in for every job when the policy declares no alwaysJobs", () =>
    Effect.gen(function* () {
      const calls: string[][] = [];
      const result = yield* mergeCiForLaunch("/repo", "example/project", badge, head).pipe(
        Effect.provide(github(policy, [], "in_progress", calls)),
      );
      expect(result).toBeUndefined();
      // Only the base's policy was read: no run or job evidence was asked for.
      expect(calls).toHaveLength(1);
    }),
  );

  it.effect("still waits for, then passes on, the jobs declared alwaysJobs", () =>
    Effect.gen(function* () {
      const launch = (jobs: ReadonlyArray<ReturnType<typeof job>>, runStatus = "completed") =>
        mergeCiForLaunch("/repo", "example/project", badge, head).pipe(
          Effect.provide(github(always, jobs, runStatus)),
        );
      const checked = [job("classify"), job("check")];
      expect(yield* launch([...checked, job("e2e 1/2"), running("e2e 2/2")], "in_progress")).toBe(
        "pending",
      );
      expect(yield* launch(checked, "in_progress")).toBe("pending");
      expect(yield* launch([...checked, job("e2e 1/2"), job("e2e 2/2", "failure")])).toBe(
        "failing",
      );
      // A finished run without the declared job never qualifies it.
      expect(yield* launch([...checked, job("e2e 1/2")])).toBe("failing");
      expect(yield* launch([...checked, job("e2e 1/2"), job("e2e 2/2")])).toBe("passing");
    }),
  );

  it.effect("verifies the whole declaration when the local check was of another head", () =>
    Effect.gen(function* () {
      const calls: string[][] = [];
      const result = yield* mergeCiForLaunch("/repo", "example/project", badge, base).pipe(
        Effect.result,
        Effect.provide(github(always, [job("e2e 1/2"), job("e2e 2/2")], "completed", calls)),
      );
      // classify, qualification, check and subscription-smoke are missing: not passing.
      expect(result).not.toMatchObject({ _tag: "Success", success: "passing" });
      expect(calls.some((args) => args[1]?.includes("actions/runs?"))).toBe(true);
    }),
  );
});

describe("lanes at the independent merge gate", () => {
  const e2e = ["e2e 1/2", "e2e 2/2"];
  const laned = {
    ...policy,
    workflows: [
      {
        path: ".github/workflows/check.yml",
        event: "pull_request",
        jobs: [
          "classify",
          "qualification",
          "check static",
          "check tests 1/1",
          "macos package",
          ...e2e,
        ],
        docsJobs: ["classify", "qualification", "docs"],
        laneJobs: {
          static: ["check static"],
          tests: ["check tests 1/1"],
          package: ["macos package"],
          e2e,
        },
        alwaysJobs: e2e,
      },
    ],
  };
  const verify = (changed: string, jobs: ReadonlyArray<ReturnType<typeof job>>, declared = laned) =>
    verifyMergeCi("/repo", "example/project", badge).pipe(
      Effect.provide(github(declared, jobs, "completed", [], changed)),
      Effect.result,
    );
  const ran = [job("classify"), job("qualification"), job("check static"), job("check tests 1/1")];
  const skipped = [job("macos package", "skipped"), ...e2e.map((name) => job(name, "skipped"))];

  it.effect("allows only reported skips of browser slots 2–8 for an ordinary source PR", () =>
    Effect.gen(function* () {
      const slots = Array.from({ length: 8 }, (_, i) => `e2e ${i + 1}/8`);
      const workflow = laned.workflows[0]!;
      const declared = {
        ...laned,
        workflows: [
          {
            ...workflow,
            focusedBrowser: true,
            jobs: [...workflow.jobs.filter((name) => !name.startsWith("e2e ")), ...slots],
            laneJobs: { ...workflow.laneJobs, e2e: slots },
            alwaysJobs: slots,
          },
        ],
      };
      const jobs = [
        ...ran,
        job("macos package"),
        ...slots.map((name, i) => job(name, i === 0 ? "success" : "skipped")),
      ];
      const source = "apps/web/src/main.tsx";
      expect(yield* verify(source, jobs, declared)).toMatchObject({ success: "passing" });
      expect(yield* verify(source, jobs.slice(0, -1), declared)).toMatchObject({
        success: "pending",
      });
      expect(
        yield* verify(source, jobs.with(jobs.length - 8, job("e2e 1/8", "skipped")), declared),
      ).toMatchObject({ success: "failing" });
      expect(
        yield* verify(source, jobs.with(jobs.length - 1, job("e2e 8/8", "failure")), declared),
      ).toMatchObject({ success: "failing" });
      const targeted = { ...declared, targetedHeavy: true };
      const portable = "apps/web/src/thread/chip.tsx";
      const lighter = jobs.with(ran.length, job("macos package", "skipped"));
      expect(yield* verify(portable, lighter, targeted)).toMatchObject({ success: "passing" });
      expect(yield* verify(portable, lighter, declared)).toMatchObject({ success: "failing" });
      expect(yield* verify("apps/desktop/src/main/ipc.ts", lighter, targeted)).toMatchObject({
        success: "failing",
      });
      expect(yield* verify(source, lighter, targeted)).toMatchObject({ success: "failing" });
      expect(
        yield* verify(portable, lighter.with(ran.length + 1, job("e2e 1/8", "skipped")), targeted),
      ).toMatchObject({ success: "failing" });
      const complete = jobs.map(({ name }) => job(name));
      for (const changed of [
        ".github/workflows/check.yml",
        ".gram/merge-ci.json",
        "apps/web/e2e/smoke.spec.ts",
      ]) {
        expect(yield* verify(changed, complete.slice(0, -1), declared)).toMatchObject({
          success: "pending",
        });
        expect(yield* verify(changed, jobs, declared)).toMatchObject({ success: "failing" });
        expect(yield* verify(changed, complete, declared)).toMatchObject({ success: "passing" });
      }
    }),
  );

  it.effect("needs none of the jobs of a lane the diff can't affect, by its own reproduction", () =>
    Effect.gen(function* () {
      const test = "packages/server/src/a.test.ts";
      expect(yield* verify(test, [...ran, ...skipped])).toMatchObject({ success: "passing" });
      // A skipped matrix shows one job under its unexpanded name, and none under the declared ones.
      expect(
        yield* verify(test, [...ran, job("e2e ${{ matrix.shard }}/2", "skipped")]),
      ).toMatchObject({ success: "passing" });
      // The lanes it did select still have to pass.
      expect(
        yield* verify(test, [...ran.slice(0, 3), job("check tests 1/1", "skipped"), ...skipped]),
      ).toMatchObject({ success: "failing" });
    }),
  );

  it.effect("needs every lane's jobs for a change the diff says can reach them", () =>
    Effect.gen(function* () {
      for (const changed of [
        "packages/server/src/runtime.ts",
        "docs/../x.ts",
        ".github/workflows/check.yml",
      ])
        expect(yield* verify(changed, [...ran, ...skipped])).toMatchObject({ success: "failing" });
      expect(yield* verify("apps/desktop/src/main/ipc.ts", [...ran, ...skipped])).toMatchObject({
        success: "failing",
      });
      expect(
        yield* verify("apps/desktop/src/main/ipc.ts", [
          ...ran,
          job("macos package"),
          ...e2e.map((name) => job(name, "skipped")),
        ]),
      ).toMatchObject({ success: "passing" });
    }),
  );

  it.effect("keeps a job a selected lane names even when an unselected lane names it too", () =>
    Effect.gen(function* () {
      const shared = {
        ...laned,
        workflows: [
          {
            ...laned.workflows[0]!,
            jobs: ["classify", "qualification", "check static", "T"],
            laneJobs: { static: ["check static"], tests: ["T"], package: ["T"], e2e: [] },
            alwaysJobs: [],
          },
        ],
      };
      // A test change selects tests, not package: T must still have run, so this fails closed.
      const result = yield* verify(
        "packages/server/src/a.test.ts",
        [job("classify"), job("qualification"), job("check static")],
        shared,
      );
      expect(result).not.toMatchObject({ _tag: "Success", success: "passing" });
    }),
  );

  it.effect("refuses a declaration that names a job in two lanes", () =>
    Effect.gen(function* () {
      const overlapping = {
        ...laned,
        workflows: [
          {
            ...laned.workflows[0]!,
            laneJobs: {
              ...laned.workflows[0]!.laneJobs,
              package: ["macos package", "check static"],
            },
          },
        ],
      };
      // Even with every job green, an ambiguous lane table is never authority.
      const result = yield* verify(
        "apps/web/src/app.tsx",
        [...ran, job("macos package"), ...e2e.map((name) => job(name))],
        overlapping,
      );
      expect(result).toMatchObject({ _tag: "Failure" });
    }),
  );

  it.effect("diffs a PR from another machine in this machine's clone, fetching what it lacks", () =>
    Effect.gen(function* () {
      // `gh` runs outside any repository (a checkout on another machine), and this machine's clone
      // lacks the head that machine pushed until it fetches it.
      const clone = "/clone";
      const test = "packages/server/src/a.test.ts";
      const asked: Array<string> = [];
      const layer = (fetched: { done: boolean }) => {
        const answer = githubAnswer(laned, [...ran, ...skipped]);
        return Layer.succeed(Proc, {
          run: (bin, args, options) => {
            if (bin !== "git") return answer(args);
            asked.push(`${options?.cwd} ${args.join(" ")}`);
            if (args.includes("fetch")) {
              fetched.done = options?.cwd === clone;
              return Effect.succeed({ status: 0, stdout: "", stderr: "", truncated: false });
            }
            return Effect.succeed(
              options?.cwd === clone && fetched.done
                ? { status: 0, stdout: diff(test), stderr: "", truncated: false }
                : { status: 128, stdout: "", stderr: "fatal: bad object", truncated: false },
            );
          },
        });
      };
      const launched = { ...badge, baseRef: "main" };
      const read = (laneDir?: string) =>
        withLaunchCi("/tmp", "example/project", launched, {
          declaredCi: true,
          ...(laneDir === undefined ? {} : { laneDir }),
        }).pipe(Effect.provide(layer({ done: false })));
      // Its e2e and package jobs were skipped, as the lanes a test change selects ask.
      expect(yield* read(clone)).toMatchObject({ mergeChecks: "passing", mergeCiDeclared: true });
      expect(asked).toContain(
        `${clone} fetch --no-tags --quiet --end-of-options origin ${base} ${head}`,
      );
      // With no diff to be had, every lane counts, and its skipped jobs hold the merge.
      expect(yield* read()).toMatchObject({ mergeChecks: "failing", mergeCiDeclared: true });
    }),
  );

  it.effect("needs every job when the base declares no lanes", () =>
    Effect.gen(function* () {
      const { laneJobs: _, ...bare } = laned.workflows[0]!;
      expect(
        yield* verify("packages/server/src/a.test.ts", [...ran, ...skipped], {
          ...laned,
          workflows: [bare],
        } as typeof laned),
      ).toMatchObject({ success: "failing" });
    }),
  );
});

describe("a run counts only when it is the PR's own", () => {
  const e2e = ["e2e 1/2", "e2e 2/2"];
  const always = {
    ...policy,
    workflows: policy.workflows.map((workflow) => ({ ...workflow, alwaysJobs: e2e })),
  };
  const own = { ...run(10), conclusion: "success" };
  // A fork's PR from a same-named branch at the same commit: its jobs skip, its run succeeds.
  const fork = {
    ...run(20),
    head_repository: { full_name: "stranger/project" },
    pull_requests: [],
  };
  // A second PR from the same branch, to another base, red.
  const otherPr = {
    ...run(30),
    conclusion: "failure",
    pull_requests: [
      {
        number: 2,
        base: { ref: "release", repo: { url: "https://api.github.com/repos/example/project" } },
      },
    ],
  };
  // One run GitHub ties to both PRs at once: nobody's evidence.
  const shared = {
    ...run(40),
    conclusion: "failure",
    pull_requests: [...own.pull_requests, ...otherPr.pull_requests],
  };
  const jobsOf: Record<number, ReadonlyArray<Record<string, unknown>>> = {
    10: ["classify", "qualification", "check", "subscription-smoke", ...e2e].map((name) =>
      job(name),
    ),
    20: ["classify", "qualification", "check", "subscription-smoke", ...e2e].map((name) => ({
      ...job(name, "skipped"),
      run_id: 20,
    })),
    30: ["check"].map((name) => ({ ...job(name, "failure"), run_id: 30 })),
    40: ["check"].map((name) => ({ ...job(name, "failure"), run_id: 40 })),
  };
  const layer = (runs: ReadonlyArray<Record<string, unknown>>) =>
    Layer.succeed(Proc, {
      run: (bin, args) => {
        if (bin === "git")
          return Effect.succeed({
            status: 0,
            stdout: diff("runtime.ts"),
            stderr: "",
            truncated: false,
          });
        let body: unknown;
        if (args.some((arg) => arg.startsWith("ref=")))
          body = { data: { repository: { object: { text: JSON.stringify(always) } } } };
        else if (args[1]?.includes("actions/runs?"))
          body = { total_count: runs.length, workflow_runs: runs };
        else {
          const id = Number(/actions\/runs\/(\d+)\//.exec(args[1] ?? "")?.[1]);
          const jobs = jobsOf[id] ?? [];
          body = { total_count: jobs.length, jobs };
        }
        return Effect.succeed({
          status: 0,
          stdout: JSON.stringify(body),
          stderr: "",
          truncated: false,
        });
      },
    });

  it.effect("follows its own run whatever newer runs share its commit and branch", () =>
    Effect.gen(function* () {
      for (const runs of [
        [own, fork, otherPr, shared],
        [shared, otherPr, fork, own],
      ]) {
        expect(
          yield* verifyMergeCi("/repo", "example/project", badge).pipe(Effect.provide(layer(runs))),
        ).toBe("passing");
      }
    }),
  );

  it.effect("neither passes nor blocks on a run that is not its own", () =>
    Effect.gen(function* () {
      const foreign = [fork, otherPr, shared];
      expect(
        yield* verifyMergeCi("/repo", "example/project", badge).pipe(
          Effect.provide(layer(foreign)),
        ),
      ).toBe("pending");
      // A fork run whose every job skipped and that GitHub calls a success never stands in for
      // the jobs a solo local check can't.
      expect(
        yield* mergeCiForLaunch("/repo", "example/project", badge, head).pipe(
          Effect.provide(layer(foreign)),
        ),
      ).toBe("pending");
    }),
  );

  it.effect("takes a run to another base as another PR's", () =>
    Effect.gen(function* () {
      expect(
        yield* verifyMergeCi("/repo", "example/project", { ...badge, baseRef: "release" }).pipe(
          Effect.provide(layer([own])),
        ),
      ).toBe("pending");
    }),
  );
});

const declaredOnly = (
  layer: Layer.Layer<Proc>,
  launched: PrStatus = { ...badge, baseRef: "main" },
) =>
  withLaunchCi("/repo", "example/project", launched, {
    declaredCi: true,
    localCheckHead: head,
  }).pipe(Effect.provide(layer));

describe("a merge that needs the CI its base declares", () => {
  it.effect("never passes on a base that declares none, whatever GitHub's checks say", () =>
    Effect.gen(function* () {
      const calls: string[][] = [];
      const undeclared = Layer.succeed(Proc, {
        run: (_bin, args) =>
          Effect.sync(() => {
            calls.push([...args]);
            return {
              status: 0,
              stdout: JSON.stringify({ data: { repository: { object: null } } }),
              stderr: "",
              truncated: false,
            };
          }),
      });
      // Required contexts green, optional ones only (a cancelled one rolls up as passing), none.
      const shown: ReadonlyArray<Partial<PrStatus>> = [
        { checks: "passing", requiredChecks: "passing" },
        { checks: "passing" },
        { checks: "none" },
      ];
      for (const checks of shown) {
        const result = yield* declaredOnly(undeclared, { ...badge, ...checks });
        expect(result).toMatchObject({ mergeChecks: "pending", mergeCiDeclared: false });
      }
      // Only the base's declaration was read each time: neither the head's runs nor a local check
      // of it stood in for it.
      expect(calls).toHaveLength(shown.length);
    }),
  );

  it.effect("checks every declared job on the head, a local check of it standing in for none", () =>
    Effect.gen(function* () {
      const jobs = policy.workflows[0]!.jobs;
      expect(
        yield* declaredOnly(
          github(
            policy,
            jobs.map((name) => job(name)),
          ),
        ),
      ).toMatchObject({
        mergeChecks: "passing",
        mergeCiDeclared: true,
      });
      expect(
        yield* declaredOnly(
          github(
            policy,
            jobs.slice(1).map((name) => job(name)),
          ),
        ),
      ).toMatchObject({ mergeChecks: "pending", mergeCiDeclared: true });
      expect(
        yield* declaredOnly(
          github(
            policy,
            jobs.map((name, i) => job(name, i === 0 ? "cancelled" : "success")),
          ),
        ),
      ).toMatchObject({ mergeChecks: "failing", mergeCiDeclared: true });
      // A cancelled run fails, however its jobs read.
      expect(
        yield* declaredOnly(
          github(
            policy,
            jobs.map((name) => job(name)),
            "completed",
            [],
            undefined,
            "cancelled",
          ),
        ),
      ).toMatchObject({ mergeChecks: "failing", mergeCiDeclared: true });
    }),
  );

  it.effect("refuses a pass once the PR was retargeted, pushed or its base moved meanwhile", () =>
    Effect.gen(function* () {
      const all = policy.workflows[0]!.jobs.map((name) => job(name));
      const moved = [
        { head: "d".repeat(40) },
        { baseRef: "release" },
        { tip: "e".repeat(40) },
      ] as const;
      for (const latest of moved) {
        const result = yield* declaredOnly(
          github(policy, all, "completed", [], undefined, undefined, latest),
        ).pipe(Effect.result);
        expect(result).toMatchObject({ _tag: "Failure" });
      }
    }),
  );
});
