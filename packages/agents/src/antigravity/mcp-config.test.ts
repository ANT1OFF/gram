import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
  lstat,
  chmod,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { antigravityMcpConfig, antigravityMcpConfigFile } from "./mcp-config.ts";

let home: string;
let file: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "gram-agy-mcp-"));
  file = antigravityMcpConfigFile(home);
});
afterEach(() => rm(home, { recursive: true, force: true }));

const place = (name: string) => ({ cwd: "/work", scope: "user" as const, name });
const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const fail = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(Effect.flip(effect));
const stdio = (command: string) => ({ type: "stdio" as const, command });

/** A config as `agy mcp add` leaves it, with keys and a server Gram doesn't know. */
const AGY_WRITTEN = {
  futureSetting: { nested: [1, 2, 3] },
  mcpServers: {
    docs: {
      disabled: false,
      headers: { "X-Test": "synthetic-header-value" },
      serverUrl: "https://mcp.example.test/docs",
      oauth: { clientId: "synthetic-client" },
    },
    lint: {
      args: ["--stdio"],
      command: "lint-mcp",
      disabled: true,
      env: { LINT_KEY: "synthetic-env-value" },
    },
    plugin: { someFutureTransport: { socket: "/tmp/x.sock" } },
  },
};

const seed = async (content: string, mode = 0o640) => {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content, { mode });
  await chmod(file, mode);
};

const configDir = () => readdir(dirname(file));

describe("Antigravity's own MCP config", () => {
  it("lists every server agy has, user-wide, without header or env values", async () => {
    await seed(JSON.stringify(AGY_WRITTEN));
    const servers = await run(antigravityMcpConfig(file).list({ checkSignIn: false }));
    expect(servers).toEqual([
      {
        name: "docs",
        scope: "user",
        transport: "http",
        url: "https://mcp.example.test/docs",
        carriesValues: true,
      },
      {
        name: "lint",
        scope: "user",
        transport: "stdio",
        command: "lint-mcp",
        args: ["--stdio"],
        carriesValues: true,
        disabled: true,
      },
      // One Gram can't describe is still listed, so nothing can be added over it unseen.
      { name: "plugin", scope: "user", transport: "other", carriesValues: false },
    ]);
    expect(JSON.stringify(servers)).not.toMatch(/synthetic-(header|env)-value/);
  });

  it("reads no file as no servers, and is the same with a project folder", async () => {
    const config = antigravityMcpConfig(file);
    expect(await run(config.list({ checkSignIn: false }))).toEqual([]);
    await seed(JSON.stringify(AGY_WRITTEN));
    expect(await run(config.list({ cwd: "/work", checkSignIn: false }))).toEqual(
      await run(config.list({ checkSignIn: false })),
    );
  });

  it("changes only the server's own entry, leaving every other byte of the file as it was", async () => {
    // What a parse and re-serialisation would change: a number past 2^53, integer-like keys'
    // order, the file's own spacing.
    const original =
      '{\n    "future": {"z": 9007199254740993, "6": true, "a": true, "1": true},\n    "mcpServers": {\n        "lint": {"command": "lint-mcp"}\n    }\n}\n';
    await seed(original, 0o640);
    const config = antigravityMcpConfig(file);
    await run(
      config.add(place("kb"), {
        type: "http",
        url: "https://kb.example.test/mcp",
        headers: { Authorization: "Bearer synthetic" },
      }),
    );
    const added = await readFile(file, "utf8");
    expect(added.startsWith(original.slice(0, original.indexOf("}\n    }")))).toBe(true);
    expect(added).toContain("9007199254740993");
    expect(JSON.parse(added).mcpServers.kb).toEqual({
      serverUrl: "https://kb.example.test/mcp",
      headers: { Authorization: "Bearer synthetic" },
    });
    expect((await stat(file)).mode & 0o777).toBe(0o640);

    await run(config.remove(place("kb")));
    expect(await readFile(file, "utf8")).toBe(original);
    await run(config.add(place("fmt"), { type: "stdio", command: "fmt-mcp", env: { A: "1" } }));
    await run(config.remove(place("lint")));
    await run(config.remove(place("fmt")));
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      future: { z: 9007199254740992, 6: true, a: true, 1: true },
      mcpServers: {},
    });
    expect(await readFile(file, "utf8")).toContain("9007199254740993");
    expect(await configDir()).toEqual(["mcp_config.json"]);
  });

  it("adds to a one-line file and to one without mcpServers", async () => {
    await seed('{"theme":"dark","mcpServers":{"a":{"command":"a"}}}');
    const config = antigravityMcpConfig(file);
    await run(config.add(place("b"), stdio("b")));
    expect(await readFile(file, "utf8")).toBe(
      '{"theme":"dark","mcpServers":{"a":{"command":"a"},"b":{"command":"b"}}}',
    );
    await seed('{\n  "theme": "dark"\n}\n', 0o644);
    expect(await run(config.list({ checkSignIn: false }))).toEqual([]);
    await run(config.add(place("b"), stdio("b")));
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      theme: "dark",
      mcpServers: { b: { command: "b" } },
    });
    expect((await stat(file)).mode & 0o777).toBe(0o644);
  });

  it("treats an empty or whitespace-only file like an absent one, keeping mode and CAS", async () => {
    for (const [blank, mode] of [
      ["", 0o640],
      ["  \n\t ", 0o644],
    ] as const) {
      await seed(blank, mode);
      const config = antigravityMcpConfig(file);
      expect(await run(config.list({ checkSignIn: false }))).toEqual([]);
      await run(config.add(place("kb"), stdio("kb-mcp")));
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
        mcpServers: { kb: { command: "kb-mcp" } },
      });
      expect((await stat(file)).mode & 0o777).toBe(mode);
      expect(await configDir()).toEqual(["mcp_config.json"]);
    }

    await seed("", 0o640);
    const theirs = '{"mcpServers":{"theirs":{"command":"t"}}}';
    const raced = antigravityMcpConfig(file, {
      beforeCommit: async () => {
        await writeFile(`${file}.agy`, theirs);
        await rename(`${file}.agy`, file);
      },
    });
    expect((await fail(raced.add(place("b"), stdio("b")))).message).toContain(
      "changed while Gram was writing it",
    );
    expect(await readFile(file, "utf8")).toBe(theirs);
    expect(await configDir()).toEqual(["mcp_config.json"]);
  });

  it("treats removing a server from an absent, empty, or whitespace-only file as a no-op", async () => {
    const config = antigravityMcpConfig(file);
    await run(config.remove(place("missing")));
    await expect(lstat(file)).rejects.toMatchObject({ code: "ENOENT" });

    for (const blank of ["", " \n\t "]) {
      await seed(blank, 0o640);
      await run(config.remove(place("missing")));
      expect(await readFile(file, "utf8")).toBe(blank);
      expect((await stat(file)).mode & 0o777).toBe(0o640);
    }
  });

  it("creates the file owner-only when agy has none yet", async () => {
    await run(antigravityMcpConfig(file).add(place("lint"), stdio("lint-mcp")));
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      mcpServers: { lint: { command: "lint-mcp" } },
    });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("never adds over a server of the same name, one it can't describe included", async () => {
    await seed(JSON.stringify(AGY_WRITTEN));
    const config = antigravityMcpConfig(file);
    for (const name of ["plugin", "docs"]) {
      const error = await fail(config.add(place(name), stdio("other")));
      expect(error.message).toContain(`already has a server called ${name}`);
    }
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(AGY_WRITTEN);
  });

  it("writes concurrent adds one after the other, so neither is lost", async () => {
    const config = antigravityMcpConfig(file);
    await run(
      Effect.all(
        ["a", "b", "c", "d"].map((name) => config.add(place(name), stdio(`${name}-mcp`))),
        { concurrency: "unbounded" },
      ),
    );
    expect(Object.keys(JSON.parse(await readFile(file, "utf8")).mcpServers).toSorted()).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });

  it("keeps an interrupted write's lock until its file work is done, so the next can't be lost", async () => {
    await seed('{"mcpServers":{}}');
    const paused = Deferred.makeUnsafe<void>();
    const resume = Deferred.makeUnsafe<void>();
    let first = true;
    const config = antigravityMcpConfig(file, {
      beforeCommit: async () => {
        if (!first) return;
        first = false;
        await Effect.runPromise(Deferred.succeed(paused, undefined));
        await Effect.runPromise(Deferred.await(resume));
      },
    });
    await run(
      Effect.scoped(
        Effect.gen(function* () {
          const a = yield* Effect.forkScoped(config.add(place("a"), stdio("a")));
          yield* Deferred.await(paused);
          const interrupting = yield* Effect.forkScoped(Fiber.interrupt(a));
          yield* Effect.yieldNow;
          const b = yield* Effect.forkScoped(config.add(place("b"), stdio("b")));
          yield* Effect.sleep("50 millis");
          yield* Deferred.succeed(resume, undefined);
          yield* Fiber.join(b);
          yield* Fiber.join(interrupting);
        }),
      ),
    );
    expect(Object.keys(JSON.parse(await readFile(file, "utf8")).mcpServers).toSorted()).toEqual([
      "a",
      "b",
    ]);
  });

  it("refuses to commit over a change made after it read the file, and keeps that change", async () => {
    await seed('{"mcpServers":{"a":{"command":"a"}}}');
    const theirs = '{"mcpServers":{"a":{"command":"a"},"theirs":{"command":"t"}}}';
    const config = antigravityMcpConfig(file, {
      beforeCommit: async () => {
        // As agy writes: a new file renamed over the old one.
        await writeFile(`${file}.agy`, theirs);
        await rename(`${file}.agy`, file);
      },
    });
    const error = await fail(config.add(place("b"), stdio("b")));
    expect(error.message).toContain("changed while Gram was writing it");
    expect(await readFile(file, "utf8")).toBe(theirs);
    expect(await configDir()).toEqual(["mcp_config.json"]);
  });

  it("refuses to create the file when agy created it meanwhile", async () => {
    const theirs = '{"mcpServers":{"theirs":{"command":"t"}}}';
    const config = antigravityMcpConfig(file, {
      beforeCommit: () => writeFile(file, theirs),
    });
    await fail(config.add(place("b"), stdio("b")));
    expect(await readFile(file, "utf8")).toBe(theirs);
  });

  it("creates the file only where none appeared after its last check", async () => {
    const theirs = '{"mcpServers":{"theirs":{"command":"t"}}}';
    const config = antigravityMcpConfig(file, {
      afterCheck: () => writeFile(file, theirs),
    });
    expect((await fail(config.add(place("b"), stdio("b")))).message).toContain("changed");
    expect(await readFile(file, "utf8")).toBe(theirs);
    expect(await configDir()).toEqual(["mcp_config.json"]);
  });

  it("refuses when someone else tightens the file's permissions while it writes", async () => {
    await seed('{"mcpServers":{}}', 0o644);
    const config = antigravityMcpConfig(file, { beforeCommit: () => chmod(file, 0o600) });
    await fail(config.add(place("b"), stdio("b")));
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readFile(file, "utf8")).toBe('{"mcpServers":{}}');
  });

  it("writes nowhere when the config folder is repointed while it writes, file or no file", async () => {
    const [first, second] = [join(home, "first"), join(home, "second")];
    await mkdir(first);
    await mkdir(second);
    await mkdir(join(home, ".gemini"));
    await symlink(first, dirname(file));
    const repointed = antigravityMcpConfig(file, {
      beforeCommit: async () => {
        await rm(dirname(file));
        await symlink(second, dirname(file));
      },
    });
    await fail(repointed.add(place("kb"), stdio("kb")));
    expect([await readdir(first), await readdir(second)]).toEqual([[], []]);

    // No config folder at all when read, and `~/.gemini` repointed before the write lands.
    await rm(join(home, ".gemini"), { recursive: true });
    const [realA, realB] = [join(home, "realA"), join(home, "realB")];
    await mkdir(realA);
    await mkdir(realB);
    await symlink(realA, join(home, ".gemini"));
    const moved = antigravityMcpConfig(file, {
      beforeCommit: async () => {
        await rm(join(home, ".gemini"));
        await symlink(realB, join(home, ".gemini"));
      },
    });
    await fail(moved.add(place("kb"), stdio("kb")));
    expect(await readdir(realB)).toEqual([]);
    expect(await readdir(join(realA, "config"))).toEqual([]);
  });

  it("never writes through or over a link, to the file or its folder", async () => {
    const managed = join(home, "managed.json");
    await writeFile(managed, JSON.stringify(AGY_WRITTEN));
    await mkdir(dirname(file), { recursive: true });
    await symlink(managed, file);
    const config = antigravityMcpConfig(file);
    expect((await run(config.list({ checkSignIn: false }))).map((s) => s.name)).toEqual([
      "docs",
      "lint",
      "plugin",
    ]);
    for (const write of [config.add(place("kb"), stdio("kb")), config.remove(place("lint"))]) {
      expect((await fail(write)).message).toContain("is a link");
    }
    expect((await lstat(file)).isSymbolicLink()).toBe(true);
    expect(JSON.parse(await readFile(managed, "utf8"))).toEqual(AGY_WRITTEN);

    // A folder repointed between the read and the write.
    await rm(dirname(file), { recursive: true });
    const [first, second] = [join(home, "first"), join(home, "second")];
    for (const folder of [first, second]) {
      await mkdir(folder);
      await writeFile(join(folder, "mcp_config.json"), '{"mcpServers":{}}');
    }
    await symlink(first, dirname(file));
    const repointed = antigravityMcpConfig(file, {
      beforeCommit: async () => {
        await rm(dirname(file));
        await symlink(second, dirname(file));
      },
    });
    await fail(repointed.add(place("kb"), stdio("kb")));
    for (const folder of [first, second]) {
      expect(await readFile(join(folder, "mcp_config.json"), "utf8")).toBe('{"mcpServers":{}}');
      expect(await readdir(folder)).toEqual(["mcp_config.json"]);
    }
  });

  it("never writes over a file it can't parse, and says so without its content", async () => {
    for (const broken of [
      '{"mcpServers": {"docs": {"serverUrl": "https://x.example.test", "headers": {"K": "synthetic-secret"',
      '["not", "an", "object"]',
      '{"mcpServers": ["synthetic-secret"]}',
      '{"mcpServers": null}',
      '{"mcpServers": "synthetic-secret"}',
    ]) {
      await seed(broken);
      const config = antigravityMcpConfig(file);
      const errors = [
        await fail(config.add(place("kb"), stdio("kb"))),
        await fail(config.remove(place("docs"))),
        await fail(config.list({ checkSignIn: false })),
      ];
      for (const error of errors) expect(error.message).not.toContain("synthetic-secret");
      expect(await readFile(file, "utf8")).toBe(broken);
      expect(await configDir()).toEqual(["mcp_config.json"]);
    }
  });

  it("refuses SSE, which Antigravity can't connect to, and a server it doesn't have", async () => {
    await seed(JSON.stringify(AGY_WRITTEN));
    const config = antigravityMcpConfig(file);
    await fail(config.add(place("old"), { type: "sse", url: "https://old.example.test/sse" }));
    await fail(config.remove(place("missing")));
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(AGY_WRITTEN);
  });
});
