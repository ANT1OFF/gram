import { SHARED_ABSENT } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { moveUnlessTaken } from "./held-files.ts";
import type { SharedStandIn } from "./stand-in.ts";
import { withStandIns } from "./stand-in-tree.ts";
import { planRound } from "./sync.ts";
import { sharedTree } from "./tree.ts";

// A stand-in replaced while the file system refuses the link that puts the new one in place.

const failing = { links: 0 };
const failingOnce = (from: string, to: string) => {
  if (failing.links > 0) {
    failing.links -= 1;
    return Promise.reject(Object.assign(new Error("synthetic: the disk failed"), { code: "EIO" }));
  }
  return moveUnlessTaken(from, to);
};

let dir: string;
const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.runPromise(effect);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const standInOf = (body: string): SharedStandIn => ({
  path: "big.bin",
  sha256: sha(body),
  size: body.length,
  mtimeMs: 1_790_000_000_000,
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gram-stand-in-crash-"));
});
afterEach(() => {
  failing.links = 0;
  return rm(dir, { recursive: true, force: true });
});

describe("a stand-in replaced when the link fails", () => {
  it("puts the old one back, so the path is never listed as gone and nothing is deleted", async () => {
    const server = sharedTree(join(dir, "server"));
    const host = withStandIns(sharedTree(join(dir, "host")), failingOnce);
    await mkdir(server.root, { recursive: true });
    await writeFile(join(server.root, "big.bin"), "version one");
    await run(host.open);
    const old = standInOf("version one");
    expect(await run(host.placeStandIn(old, SHARED_ABSENT))).toEqual({ placed: true });
    expect((await run(host.list)).entries).toHaveLength(1);

    failing.links = 1;
    const replaced = await run(
      Effect.exit(host.placeStandIn(standInOf("version two"), old.sha256)),
    );
    expect(replaced._tag).toBe("Failure");
    const [onServer, onHost] = await run(Effect.all([server.list, host.list]));
    expect(onHost.entries).toEqual([
      expect.objectContaining({ path: "big.bin", sha256: old.sha256, remote: true }),
    ]);
    const plan = planRound(onServer, onHost, {
      files: { "big.bin": old.sha256 },
      server: onServer.mirror,
      host: onHost.mirror,
    });
    expect(plan.steps.filter((step) => step.kind === "delete")).toEqual([]);
  });
});
