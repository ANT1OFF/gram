import { ProcSpawnError, Proc } from "@gram/git";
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
      if (args[0] === "symbolic-ref" || (args[0] === "worktree" && args[1] === "list")) {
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
    if (args[0] === "api" && args[1] === "user") {
      const login = world.ghLogin === undefined ? TEST_GH_LOGIN : world.ghLogin;
      return login === null
        ? { status: 1, stdout: "", stderr: "not signed in", truncated: false }
        : { status: 0, stdout: `${login}\n`, stderr: "", truncated: false };
    }
    if (args[0] === "pr" && args[1] === "view" && !args.includes("--jq")) {
      const head = world.prHeads.get(Number(args[2]));
      const repo = args[args.indexOf("--repo") + 1];
      if (head === undefined) {
        return { status: 1, stdout: "", stderr: "no pull requests found", truncated: false };
      }
      const view = {
        number: Number(args[2]),
        url: `https://${world.prHost ?? "github.com"}/${repo}/pull/${args[2]}`,
        title: "t",
        headRefName: head.headRefName,
        isCrossRepository: head.fork === true,
        state: head.state ?? "OPEN",
        headRefOid: head.headRefOid ?? "h1",
        baseRefName: head.baseRef ?? "main",
        author: head.author ?? {
          login: world.ghLogin ?? TEST_GH_LOGIN,
          is_bot: false,
        },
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
