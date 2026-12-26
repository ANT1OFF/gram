#!/usr/bin/env node
// Splits the check over CI jobs: prints a JSON array of run.mjs argument strings, one per job.
// With `--base <ref>`, only the projects the change since that commit can affect, over as many
// shards as the time of their test files fills; without it, everything. The static stages always run.
//
//   node tools/check/plan.mjs [--base <ref>] [--max-shards <count>]
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { affected, workspaces } from "./affected.mjs";
import { checkParts, testSeconds } from "./parts.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const git = (args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
    .split("\0")
    .filter((path) => path !== "");
const graph = workspaces(root);
const max = process.argv.indexOf("--max-shards");
const limit = max === -1 ? undefined : Number(process.argv[max + 1]);
const i = process.argv.indexOf("--base");
const base = i === -1 ? undefined : process.argv[i + 1];
if (i !== -1 && !base) throw new Error("--base needs a commit");
const scope =
  base === undefined
    ? { all: true, reason: "no base" }
    : affected(
        git(["diff", "--name-only", "--relative", "--no-renames", "-z", base, "HEAD", "--"]),
        graph,
      );
process.stderr.write(
  `Affected: ${scope.all ? `everything (${scope.reason})` : scope.projects.join(", ") || "no Vitest project"}\n`,
);
process.stdout.write(
  `${JSON.stringify(checkParts(scope, testSeconds(git(["ls-files", "-z"]), graph), limit))}\n`,
);
