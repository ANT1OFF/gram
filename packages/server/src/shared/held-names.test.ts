import { SHARED_ABSENT } from "@gram/contracts";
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

  it("are refused by a copy of any release on the other side", async () => {
    await put(host.root, ".env", "TOKEN=synthetic");
    await put(host.root, "notes/plan.md", "plan");
    // A host from before this listed them as files to carry, and deleted what it was asked to.
    const asked: string[] = [];
    const older: SharedSide = {
      ...host,
      remove: (path, ifMatch) => {
        asked.push(path);
        return host.remove(path, ifMatch);
      },
      list: host.list.pipe(
        Effect.map((listing) => ({
          ...listing,
          held: [],
          entries: [
            ...listing.entries,
            { path: ".env", size: 15, mtimeMs: Date.now(), sha256: sha("TOKEN=synthetic") },
          ],
        })),
      ),
    };
    const done = await run(syncRound(server, older, { files: {} }));
    expect(await exists(server.root, ".env")).toBe(false);
    expect(await exists(server.root, "notes/plan.md")).toBe(true);
    expect(done.copied).toBe(1);
    // Agreed before, gone here since: it is not asked to delete its copy.
    await run(
      syncRound(server, older, {
        ...done.base,
        files: { ...done.base.files, ".env": sha("TOKEN=synthetic") },
      }),
    );
    expect(asked).toEqual([]);
    // Nor does the tree itself take one in, or delete one, whoever asks.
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

  it("are each named in a listing, so a control plane of an older release leaves them alone", async () => {
    // An older planner protects only the exact paths a listing holds, and once carried dotfolders.
    for (const path of [
      ".github/workflows/ci.yml",
      ".env",
      "keys/server.key",
      "credentials/report.md",
      "notes/plan.md",
    ])
      await put(host.root, path, path);
    const listing = await run(host.list);
    expect(listing.complete).toBe(true);
    expect(listing.held.toSorted()).toEqual([
      ".env",
      ".github/workflows/ci.yml",
      "keys/server.key",
    ]);
    // A folder's name alone holds nothing back: what is held is judged on each file's own path.
    expect(listing.entries.map((entry) => entry.path).toSorted()).toEqual([
      "credentials/report.md",
      "notes/plan.md",
    ]);
  });
});
