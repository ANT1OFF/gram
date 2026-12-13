import { PR_PROVENANCE_QUERY, ProcSpawnError, Proc } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import type { World } from "./test-harness.ts";

/** The synthetic GitHub login the fake `gh` runs as, unless a world says otherwise. */
export const TEST_GH_LOGIN = "gram-test";

/** The fake `gh` and git a world answers with, for a test that reads GitHub outside the server. */
export const fakeGh = (world: World) => {
  const fakeRun = (bin: string, args: ReadonlyArray<string>, cwd: string, token?: string) => {
    if (bin === "git") {
      if (
        args[0] === "symbolic-ref" ||
        args[0] === "rev-parse" ||
        (args[0] === "worktree" && args[1] === "list")
      ) {
        const out = spawnSync(bin, args, { cwd, encoding: "utf8", timeout: 2_000 });
        return {
          status: out.status ?? 1,
          stdout: out.stdout,
          stderr: out.stderr,
          truncated: false,
        };
      }
      const origin = `${world.origin ?? "https://github.com/acme/app.git"}\n`;
      return { status: 0, stdout: origin, stderr: "", truncated: false };
    }
    world.ghCalls.push([bin, ...args]);
    world.ghDirs.push(cwd);
    world.ghTokens.push(token);
    if (args[0] === "pr" && args[1] === "create" && world.prHeads.has(12)) {
      world.createdPrAt = new Date().toISOString().slice(0, 19) + "Z";
      return {
        status: 0,
        stdout: "https://github.com/acme/app/pull/12",
        stderr: "",
        truncated: false,
      };
    }
    if (args[0] === "pr" && args[1] === "list") {
      const branch = args.find((arg) => arg.startsWith("--head="))?.slice("--head=".length);
      const number = branch === undefined ? undefined : world.openPrs.get(branch);
      const listed = number === undefined ? [] : [{ number, isCrossRepository: false }];
      return {
        status: 0,
        stdout: JSON.stringify(listed),
        stderr: "",
        truncated: false,
      };
    }
    if (
      args[0] === "api" &&
      args[1] === "graphql" &&
      args.includes(`query=${PR_PROVENANCE_QUERY}`)
    ) {
      const value = (key: string) =>
        args.find((arg) => arg.startsWith(`${key}=`))?.slice(key.length + 1);
      const head = world.prHeads.get(Number(value("number")));
      if (head === undefined)
        return { status: 1, stdout: "", stderr: "Could not resolve", truncated: false };
      const viewer = world.ghLogin === undefined ? TEST_GH_LOGIN : world.ghLogin;
      const author = head.author ?? { login: viewer ?? TEST_GH_LOGIN };
      const data = {
        viewer: viewer === null ? null : { login: viewer },
        repository: {
          pullRequest: {
            isCrossRepository: head.fork === true,
            headRepository: {
              nameWithOwner: `${head.fork === true ? "fork-owner" : value("owner")}/${value("name")}`,
            },
            author: { __typename: author.type ?? "User", login: author.login },
          },
        },
      };
      return { status: 0, stdout: JSON.stringify({ data }), stderr: "", truncated: false };
    }
    const runsOn = /^repos\/[\w.-]+\/[\w.-]+\/actions\/runs$/;
    if (args[0] === "api" && args[1] === "-X" && args[2] === "GET" && runsOn.test(args[3] ?? "")) {
      const sha = args.find((arg) => arg.startsWith("head_sha="))?.slice("head_sha=".length);
      const repo = /^repos\/([\w.-]+\/[\w.-]+)\//.exec(args[3] ?? "")?.[1];
      const branch = [...world.prHeads.values()].find((h) => h.headRefOid === sha)?.headRefName;
      const runs = (world.headRuns.get(sha ?? "") ?? []).map((run) => ({
        head_sha: sha,
        head_branch: branch ?? null,
        event: "pull_request",
        head_repository: repo === undefined ? null : { full_name: repo },
        ...run,
      }));
      return {
        status: 0,
        stdout: JSON.stringify({ workflow_runs: runs }),
        stderr: "",
        truncated: false,
      };
    }
    const rerun = /^repos\/[\w.-]+\/[\w.-]+\/actions\/runs\/(\d+)\/rerun-failed-jobs$/.exec(
      args[3] ?? "",
    );
    if (args[0] === "api" && args[2] === "POST" && rerun !== null) {
      const run = [...world.headRuns.values()].flat().find((r) => r.id === Number(rerun[1]));
      if (run === undefined || run.status !== "completed")
        return { status: 1, stdout: "", stderr: "HTTP 403", truncated: false };
      run.status = "queued";
      run.conclusion = null;
      return { status: 0, stdout: "", stderr: "", truncated: false };
    }
    if (
      args[0] === "pr" &&
      args[1] === "merge" &&
      args.includes("--match-head-commit") &&
      world.mergeQueued !== true
    ) {
      const merged = world.prHeads.get(Number(args[2]));
      if (merged !== undefined) world.prHeads.set(Number(args[2]), { ...merged, state: "MERGED" });
    }
    if (args[0] === "pr" && (args[1] === "merge" || args.includes("autoMergeRequest"))) {
      const key = `${args[args.indexOf("--repo") + 1]?.toLowerCase()}#${args[2]}`;
      if (world.autoMergeStuck && (args[1] === "view" || args.includes("--disable-auto")))
        return { status: 1, stdout: "", stderr: "HTTP 502", truncated: false };
      if (args[1] === "view") {
        const armed = world.autoMerges.has(key);
        return { status: 0, stdout: `${armed}\n`, stderr: "", truncated: false };
      }
      if (args.includes("--disable-auto")) world.autoMerges.delete(key);
      else if (args.includes("--auto")) {
        const method = (["squash", "merge", "rebase"] as const).find((m) =>
          args.includes(`--${m}`),
        );
        world.autoMerges.set(key, { base: "main", method: method ?? "merge", head: "" });
      }
    }
    if (args[0] === "pr" && args[1] === "view" && !args.includes("--jq")) {
      const head = world.prHeads.get(Number(args[2]));
      const repo = args[args.indexOf("--repo") + 1];
      if (head === undefined) {
        return { status: 1, stdout: "", stderr: "no pull requests found", truncated: false };
      }
      const now = world.createdPrAt;
      const view = {
        ...(args.some((a) => a.includes("createdAt"))
          ? {
              createdAt: now,
              updatedAt: now,
              isDraft: false,
              headRepository: { name: repo?.split("/")[1] },
              headRepositoryOwner: { login: repo?.split("/")[0] },
            }
          : {}),
        number: Number(args[2]),
        url: `https://${world.prHost ?? "github.com"}/${repo}/pull/${args[2]}`,
        title: "t",
        headRefName: head.headRefName,
        isCrossRepository: head.fork === true,
        state: head.state ?? "OPEN",
        headRefOid: head.headRefOid ?? "h1",
        baseRefName: head.baseRef ?? "main",
      };
      return {
        status: 0,
        stdout: JSON.stringify(view),
        stderr: "",
        truncated: false,
      };
    }
    return { status: 0, stdout: "", stderr: "", truncated: false };
  };
  return Layer.succeed(Proc, {
    run: (bin, args, { cwd, env }) =>
      (bin === "gh" && args[0] === "pr" && args[1] === "merge"
        ? (world.mergeLaunch ?? Effect.void)
        : Effect.void
      ).pipe(
        Effect.andThen(
          Effect.suspend(() =>
            existsSync(cwd)
              ? Effect.succeed(fakeRun(bin, args, cwd, env?.["GH_TOKEN"]))
              : Effect.fail(new ProcSpawnError({ bin, message: `spawn ${bin} ENOENT` })),
          ).pipe(
            Effect.tap(() =>
              bin === "gh" && args[0] === "pr" && args[1] === "view" && !args.includes("--jq")
                ? (world.prHeadRead ?? Effect.void)
                : Effect.void,
            ),
          ),
        ),
      ),
  });
};
