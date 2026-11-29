import { isSharedPath, SHARED_ABSENT, type SharedListing } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type SharedBase, type SharedSide, syncRound } from "./sync.ts";
import { sharedTree, type SharedTree } from "./tree.ts";

let dir: string;
let server: SharedTree;
let host: SharedTree;

const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.runPromise(effect);
const put = async (root: string, path: string, text: string) => {
  const file = join(root, path);
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, text);
};
const exists = (root: string, path: string) =>
  stat(join(root, path)).then(
    () => true,
    () => false,
  );
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

const SECRETS = [".env", "deploy/server.key", "notes/credentials.json", ".config/tool/settings"];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gram-shared-held-"));
  server = sharedTree(join(dir, "server"));
  host = sharedTree(join(dir, "host"));
  await run(server.open);
  await run(host.open);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("names that may hold a secret", () => {
  it("stay on both sides once agreed, and are never deleted nor carried", async () => {
    // Agreed by a release that still carried them: on both sides, and in the record.
    for (const path of [...SECRETS, "notes/plan.md"]) {
      await put(server.root, path, `body of ${path}`);
      await put(host.root, path, `body of ${path}`);
    }
    const [onServer, onHost] = await Promise.all([run(server.list), run(host.list)]);
    expect(onServer.entries.map((entry) => entry.path)).toEqual(["notes/plan.md"]);
    const base: SharedBase = {
      files: Object.fromEntries(
        [...SECRETS, "notes/plan.md"].map((path) => [path, sha(`body of ${path}`)]),
      ),
      server: onServer.mirror,
      host: onHost.mirror,
    };
    // Gone from one side each: what reads as a delete is left alone on the other.
    await rm(join(host.root, ".env"));
    await rm(join(server.root, "deploy/server.key"));
    await put(server.root, ".npmrc", "registry token");
    const done = await run(syncRound(server, host, base));
    expect(done.deleted).toBe(0);
    expect(done.copied).toBe(0);
    expect(await exists(server.root, ".env")).toBe(true);
    expect(await exists(host.root, "deploy/server.key")).toBe(true);
    expect(await exists(host.root, ".npmrc")).toBe(false);
    for (const path of ["notes/credentials.json", ".config/tool/settings", "notes/plan.md"]) {
      expect(await readFile(join(server.root, path), "utf8")).toBe(`body of ${path}`);
      expect(await readFile(join(host.root, path), "utf8")).toBe(`body of ${path}`);
    }
    // And the next round, from the record this one wrote, deletes nothing either.
    expect((await run(syncRound(server, host, done.base))).deleted).toBe(0);
    expect(await exists(server.root, ".env")).toBe(true);
    expect(await exists(host.root, "deploy/server.key")).toBe(true);
  });

  it("are never taken in, nor deleted, by the tree itself, whoever asks", async () => {
    await put(host.root, ".env", "TOKEN=synthetic");
    const refused = await run(
      Effect.flip(
        server.write({
          path: ".env",
          offset: 0,
          data: Buffer.from("x").toString("base64"),
          size: 1,
          mtimeMs: 1,
          sha256: sha("x"),
          ifMatch: SHARED_ABSENT,
        }),
      ),
    );
    expect(refused._tag).toBe("InvalidState");
    expect((await run(host.remove(".env", sha("TOKEN=synthetic")))).removed).toBe(false);
    expect(await exists(host.root, ".env")).toBe(true);
  });
});

/** A copy as a release from before held names lists it: every plain file is one to carry. */
const asOlderRelease = (tree: SharedTree): SharedSide => ({
  ...tree,
  list: tree.list.pipe(
    Effect.flatMap((listing) =>
      Effect.promise(async () => {
        const unheld = listing.held.filter(isSharedPath);
        const entries = await Promise.all(
          unheld.map(async (path) => {
            const file = join(tree.root, path);
            const info = await stat(file);
            return {
              path,
              size: info.size,
              mtimeMs: info.mtimeMs,
              sha256: sha(await readFile(file, "utf8")),
            };
          }),
        );
        return {
          ...listing,
          held: listing.held.filter((path) => !isSharedPath(path)),
          entries: [...listing.entries, ...entries],
        };
      }),
    ),
  ),
});

/**
 * What a planner from before held names deletes: a path agreed in `base`, missing from one complete
 * listing and unchanged in the other, unless a listing holds that exact path.
 */
const olderPlannerDeletes = (here: SharedListing, there: SharedListing, base: SharedBase) => {
  const held = new Set([...here.held, ...there.held]);
  const onServer = new Map(here.entries.map((entry) => [entry.path, entry.sha256]));
  const onHost = new Map(there.entries.map((entry) => [entry.path, entry.sha256]));
  return Object.entries(base.files).flatMap(([path, was]) => {
    if (held.has(path)) return [];
    const s = onServer.get(path);
    const h = onHost.get(path);
    if (s === undefined && h === was && here.complete) return [`host:${path}`];
    if (h === undefined && s === was && there.complete) return [`server:${path}`];
    return [];
  });
};

const AGREED = [
  ".github/workflows/ci.yml",
  ".env",
  "deploy/server.key",
  "credentials/report.md",
  "notes/plan.md",
];

const agreedOnBoth = async () => {
  for (const path of AGREED) {
    await put(server.root, path, `body of ${path}`);
    await put(host.root, path, `body of ${path}`);
  }
  const [onServer, onHost] = await Promise.all([run(server.list), run(host.list)]);
  return {
    files: Object.fromEntries(AGREED.map((path) => [path, sha(`body of ${path}`)])),
    server: onServer.mirror,
    host: onHost.mirror,
  } satisfies SharedBase;
};

describe("names agreed before this release, across an upgrade in either order", () => {
  it("are deleted nowhere when the machine is upgraded before the control plane", async () => {
    const base = await agreedOnBoth();
    const olderControlPlane = await run(asOlderRelease(server).list);
    const upgradedMachine = await run(host.list);
    expect(olderPlannerDeletes(olderControlPlane, upgradedMachine, base)).toEqual([]);
    // A folder named like a credential holds nothing back: its files still sync as before.
    expect(upgradedMachine.entries.map((entry) => entry.path)).toContain("credentials/report.md");
  });

  it("are deleted nowhere when the control plane is upgraded before the machine", async () => {
    const base = await agreedOnBoth();
    const asked: string[] = [];
    const older = asOlderRelease(host);
    const olderMachine: SharedSide = {
      ...older,
      remove: (path, ifMatch) => {
        asked.push(path);
        return host.remove(path, ifMatch);
      },
    };
    // A thread here deletes two held files: the machine's copies stay all the same.
    await rm(join(server.root, ".env"));
    await rm(join(server.root, ".github/workflows/ci.yml"));
    const first = await run(syncRound(server, olderMachine, base));
    const second = await run(syncRound(server, olderMachine, first.base));
    expect(first.deleted + second.deleted).toBe(0);
    expect(asked).toEqual([]);
    for (const path of AGREED) expect(await exists(host.root, path)).toBe(true);
    for (const path of ["deploy/server.key", "credentials/report.md", "notes/plan.md"])
      expect(await exists(server.root, path)).toBe(true);
    // Nor is a held file the older machine lists carried here.
    expect(await exists(server.root, ".env")).toBe(false);
  });
});
