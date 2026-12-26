import { describe, expect, it } from "@effect/vitest";
import type { AgentEvent, GramUIMessageChunk, MessageId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { installedPackages, withInstalledPackages } from "./installed-packages.ts";

const HASH = `sha512-${"Ab1+/".repeat(17)}A==`;
const OTHER = `sha512-${"Zz9+/".repeat(17)}Z==`;

const machine = () => {
  const root = mkdtempSync(join(tmpdir(), "gram-installed-"));
  const write = (path: string, body: unknown) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
  };
  const has = (folder: string, name: string, version: string) =>
    write(join(folder, "node_modules", name, "package.json"), { name, version });
  const env = {
    PATH: `${root}/node/bin:/usr/bin`,
    npm_config_cache: `${root}/npm`,
    BUN_INSTALL: `${root}/bun`,
  };
  const told = (command: string, output = "", startedAt = 0) =>
    installedPackages(command, output, {
      cwd: join(root, "repo"),
      env,
      tmpDir: `${root}/tmp`,
      startedAt,
    });
  const look = async (command: string, output = "") =>
    (await told(command, output)).map(({ written: _, ...each }) => each);
  return { root, write, has, look, told };
};

const npmLock = (name: string, version: string, integrity: string) => ({
  packages: { [`node_modules/${name}`]: { version, integrity } },
});

describe("the packages a shell call named, as they are on disk", () => {
  it("npm install: the version on disk and the hash npm kept for it", async () => {
    const { has, write, look } = machine();
    has("repo", "is-odd", "3.0.1");
    write("repo/node_modules/.package-lock.json", npmLock("is-odd", "3.0.1", HASH));
    expect(await look("npm install is-odd@3")).toEqual([
      { name: "is-odd", version: "3.0.1", integrity: HASH },
    ]);
  });

  it("gives no hash of another version, and nothing when the exact version asked for isn't there", async () => {
    const { has, write, look } = machine();
    has("repo", "is-odd", "3.0.1");
    write("repo/node_modules/.package-lock.json", npmLock("is-odd", "2.0.0", HASH));
    expect(await look("npm install is-odd")).toEqual([{ name: "is-odd", version: "3.0.1" }]);
    expect(await look("npm install is-odd@9.9.9")).toEqual([]);
  });

  it("npx: the project's own copy, else the one npx fetched for that very spec", async () => {
    const { has, write, look } = machine();
    has("npm/_npx/f4a4099ca04f2131", "semver", "7.8.6");
    write(
      "npm/_npx/f4a4099ca04f2131/node_modules/.package-lock.json",
      npmLock("semver", "7.8.6", HASH),
    );
    expect(await look("npx -y semver@7 1.2.3")).toEqual([
      { name: "semver", version: "7.8.6", integrity: HASH },
    ]);
    expect(await look("npx semver 1.2.3")).toEqual([]);
    has("repo", "semver", "6.3.1");
    expect(await look("npx semver 1.2.3")).toEqual([{ name: "semver", version: "6.3.1" }]);
    expect((await look("npx semver@7 1.2.3"))[0]?.version).toBe("7.8.6");
  });

  it("bunx: from Bun's cache, as this Bun and older ones keep it", async () => {
    const { has, write, look } = machine();
    const user = process.getuid?.() ?? 0;
    const kept = `bun/install/cache/.bunx-${user}/cowsay@latest`;
    has(kept, "cowsay", "1.6.0");
    write(
      `${kept}/bun.lock`,
      `{\n  "packages": {\n    "cowsay": ["cowsay@1.6.0", "", { "bin": "x" }, "${HASH}"],\n  }\n}`,
    );
    has(`tmp/bunx-${user}-@acme/tool@2.1.0`, "@acme/tool", "2.1.0");
    expect(await look("bunx cowsay hi && bunx @acme/tool@2.1.0")).toEqual([
      { name: "cowsay", version: "1.6.0", integrity: HASH },
      { name: "@acme/tool", version: "2.1.0" },
    ]);
  });

  it("reads pnpm's and yarn's lockfiles, from the folder the command went to", async () => {
    const { has, write, look } = machine();
    has("repo/a", "@acme/x", "1.0.0");
    write(
      "repo/a/node_modules/.pnpm/lock.yaml",
      `packages:\n\n  '@acme/x@1.0.0':\n    resolution: {integrity: ${HASH}}\n`,
    );
    has("repo/b", "is-odd", "3.0.1");
    write(
      "repo/b/yarn.lock",
      `# yarn lockfile v1\n\n\nis-odd@3:\n  version "3.0.1"\n  resolved "https://r.example/x.tgz"\n  integrity ${OTHER}\n`,
    );
    expect(await look("cd a && pnpm add @acme/x")).toEqual([
      { name: "@acme/x", version: "1.0.0", integrity: HASH },
    ]);
    expect(await look("yarn --cwd=b add is-odd@3")).toEqual([
      { name: "is-odd", version: "3.0.1", integrity: OTHER },
    ]);
  });

  it("finds a global install, and packages only the output names", async () => {
    const { has, look } = machine();
    has("node/lib", "typescript", "5.9.3");
    has("repo", "typescript", "4.0.0");
    has("repo", "zod", "4.1.0");
    expect(await look("npm install -g typescript")).toEqual([
      { name: "typescript", version: "5.9.3" },
    ]);
    expect(await look("bun install", "\n+ zod@4.1.0\n")).toEqual([
      { name: "zod", version: "4.1.0" },
    ]);
  });

  it("says whether the package was put there since the call started", async () => {
    const { has, told } = machine();
    has("repo", "is-odd", "3.0.1");
    expect(await told("npm install is-odd")).toMatchObject([{ written: true }]);
    expect(await told("npm install is-odd", "", Date.now() + 60_000)).toMatchObject([
      { version: "3.0.1", written: false },
    ]);
  });

  it("tells nothing of dlx or of other commands", async () => {
    const { has, look } = machine();
    has("repo", "vite", "7.0.0");
    expect(await look("pnpm dlx vite")).toEqual([]);
    expect(await look("grep vite README.md")).toEqual([]);
  });

  it("leaves out a version or hash that isn't one", async () => {
    const { has, write, look } = machine();
    has("repo", "a", "1.0.0 ghp_secret");
    has("repo", "c", `1.0.0-${"9".repeat(200)}`);
    has("repo", "b", "1.0.0");
    write("repo/node_modules/.package-lock.json", npmLock("b", "1.0.0", "my secret"));
    expect(await look("npm install a b c")).toEqual([{ name: "b", version: "1.0.0" }]);
  });
});

const chunk = (each: GramUIMessageChunk): AgentEvent => ({
  type: "chunk",
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a test's message id
  messageId: "m1" as MessageId,
  chunk: each,
});

describe("a session's events", () => {
  it.effect("put them on the finished call's result, from the folder it started in", () =>
    Effect.gen(function* () {
      const { root, has } = machine();
      has("repo", "zod", "4.1.0");
      const events: ReadonlyArray<AgentEvent> = [
        { type: "cwd", cwd: join(root, "repo") },
        chunk({
          type: "tool-input-available",
          toolCallId: "c1",
          toolName: "Bash",
          input: { command: "npm install zod" },
        }),
        { type: "cwd", cwd: root },
        chunk({ type: "tool-output-available", toolCallId: "c1", output: "", preliminary: true }),
        chunk({ type: "tool-output-available", toolCallId: "c1", output: { stdout: "" } }),
        chunk({ type: "tool-output-available", toolCallId: "c2", output: "other" }),
      ];
      const told = yield* Stream.runCollect(
        withInstalledPackages(Stream.fromIterable(events), { cwd: "/" }),
      );
      expect(told).toHaveLength(events.length);
      expect(told[4]).toMatchObject({
        chunk: { toolMetadata: { installedPackages: [{ name: "zod", version: "4.1.0" }] } },
      });
      for (const index of [0, 1, 2, 3, 5]) expect(told[index]).toEqual(events[index]);
    }),
  );
});
