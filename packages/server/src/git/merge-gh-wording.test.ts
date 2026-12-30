import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { refusalOf } from "./merge-refusals.ts";

/**
 * How the real `gh` words a failure decides whether a base is freed: `HTTP <status>` for a read of the
 * pull request, never for the merge itself. A `gh` that changed that must fail here. Its look at what
 * GitHub offers, which it keeps for a day, is worded as the merge is, so that one still holds a base.
 */
const hasGh = spawnSync("gh", ["--version"]).status === 0;
const HEAD = "a".repeat(40);
const FIELDS = { fields: [{ name: "isInMergeQueue" }, { name: "isMergeQueueEnabled" }] };
const PULL = {
  id: "PR_1",
  number: 7,
  state: "OPEN",
  title: "Invented",
  mergeStateStatus: "CLEAN",
  headRefName: "feat/a",
  baseRefName: "main",
  headRefOid: HEAD,
  isInMergeQueue: false,
  isMergeQueueEnabled: false,
  isCrossRepository: false,
  headRepositoryOwner: { login: "acme" },
  headRepository: { name: "app" },
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** Merges with the real `gh` at a GitHub that answers its reads, or the merge, with `status`. */
const merging = async (
  failing: "what GitHub offers" | "the pull request" | "the merge",
  status: number,
) => {
  const dir = mkdtempSync(join(tmpdir(), "gh-w-"));
  const socket = join(dir, "s");
  let merges = 0;
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const { query } = JSON.parse(body || "{}") as { query?: string };
      const isMerge = query?.includes("mergePullRequest(") === true;
      if (isMerge) merges += 1;
      const types = [...(query ?? "").matchAll(/(\w+):\s*__type/g)].map(([, name]) => name!);
      const data =
        types.length > 0
          ? Object.fromEntries(types.map((name) => [name, FIELDS]))
          : { repository: { pullRequest: PULL } };
      const asks = isMerge
        ? "the merge"
        : types.length > 0
          ? "what GitHub offers"
          : "the pull request";
      const fails = asks === failing;
      res.writeHead(fails ? status : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(fails ? { message: "HTTP 502: invented" } : { data }));
    });
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, "config.yml"), `http_unix_socket: ${socket}\nprompt: disabled\n`);
  const args = ["pr", "merge", "7", "--squash", "--match-head-commit", HEAD, "--repo", "acme/app"];
  const env = { PATH: process.env["PATH"], HOME: dir, GH_CONFIG_DIR: dir, GH_TOKEN: "invented" };
  const said = await new Promise<string>((resolve) =>
    execFile("gh", args, { env, timeout: 30_000 }, (_error, _out, stderr) => resolve(stderr)),
  );
  return { said, merges };
};

describe.skipIf(!hasGh)("what the real gh says as it merges", () => {
  it.each([401, 403, 404, 422, 429, 500, 502, 503, 504])(
    "a %i as it reads the pull request: it sent no merge, and says so",
    async (status) => {
      const { said, merges } = await merging("the pull request", status);
      expect(merges).toBe(0);
      expect(refusalOf(said), said).toEqual({ by: "gh", waitsForApproval: false });
    },
  );

  it.each([401, 403, 404, 408, 409, 422, 429, 499, 500, 502, 503, 504])(
    "a %i on the merge itself is never taken for such a read",
    async (status) => {
      const { said, merges } = await merging("the merge", status);
      expect(merges).toBe(1);
      expect(said).toMatch(/^non-200 OK status code: /);
      expect(refusalOf(said)).toBeUndefined();
    },
  );

  it("a 502 as it looks what GitHub offers is worded as the merge's, so it stays unknown", async () => {
    const { said, merges } = await merging("what GitHub offers", 502);
    expect(merges).toBe(0);
    expect(refusalOf(said), said).toBeUndefined();
  });
});
