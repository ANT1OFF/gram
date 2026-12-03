import { SHARED_ABSENT } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { moveUnlessTaken } from "./held-files.ts";
import type { SharedStandIn } from "./stand-in.ts";
import { standInsLinkedBy } from "./stand-in-tree.ts";
import { planRound, syncRound } from "./sync.ts";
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
    const host = standInsLinkedBy(sharedTree(join(dir, "host")), failingOnce);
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

  it.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "holds the path when putting the old one back fails too, and puts it back at the next listing",
    async () => {
      const server = sharedTree(join(dir, "server"));
      const root = join(dir, "host");
      const lockedOut = async (from: string, to: string) => {
        await chmod(root, 0o500);
        throw Object.assign(new Error("synthetic: the disk failed"), { code: "EIO", from, to });
      };
      const host = standInsLinkedBy(sharedTree(root), lockedOut);
      await mkdir(server.root, { recursive: true });
      await writeFile(join(server.root, "big.bin"), "version one");
      await run(host.open);
      const old = standInOf("version one");
      await run(
        standInsLinkedBy(sharedTree(root), moveUnlessTaken).placeStandIn(old, SHARED_ABSENT),
      );
      const [onServer, onHost] = await run(Effect.all([server.list, host.list]));
      const first = {
        base: { files: { "big.bin": old.sha256 }, server: onServer.mirror, host: onHost.mirror },
      };
      try {
        const replaced = await run(
          Effect.exit(host.placeStandIn(standInOf("version two"), old.sha256)),
        );
        expect(replaced._tag).toBe("Failure");
        const held = await run(host.list);
        expect(held.held).toContain("big.bin");
        const round = await run(syncRound(server, host, first.base));
        expect(round.deleted).toBe(0);
      } finally {
        await chmod(root, 0o700);
      }
      expect((await run(host.list)).entries).toEqual([
        expect.objectContaining({ path: "big.bin", sha256: old.sha256, remote: true }),
      ]);
      expect((await run(server.list)).entries).toHaveLength(1);
    },
  );
});
