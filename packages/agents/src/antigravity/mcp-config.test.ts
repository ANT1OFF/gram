import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { antigravityMcpConfig, antigravityMcpConfigFile } from "./mcp-config.ts";

let home: string;
let file: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "gram-agy-mcp-"));
  file = antigravityMcpConfigFile(home);
});
afterEach(() => rm(home, { recursive: true, force: true }));

const place = (name: string) => ({
  cwd: "/work",
  scope: "user" as const,
  name,
});
const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const fail = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(Effect.flip(effect));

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
    lint: { args: ["--stdio"], command: "lint-mcp", disabled: true },
    plugin: { someFutureTransport: { socket: "/tmp/x.sock" } },
  },
};

const seed = async (content: string, mode = 0o640) => {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content, { mode });
};

describe("Antigravity's own MCP config", () => {
  it("lists what agy wrote, user-wide, without header or env values", async () => {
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
        carriesValues: false,
        disabled: true,
      },
    ]);
    expect(JSON.stringify(servers)).not.toContain("synthetic-header-value");
  });

  it("reads no file as no servers, and is the same with a project folder", async () => {
    const config = antigravityMcpConfig(file);
    expect(await run(config.list({ checkSignIn: false }))).toEqual([]);
    await seed(JSON.stringify(AGY_WRITTEN));
    expect(await run(config.list({ cwd: "/work", checkSignIn: false }))).toEqual(
      await run(config.list({ checkSignIn: false })),
    );
  });

  it("adds and removes one server, keeping everything else in the file and its permissions", async () => {
    await seed(JSON.stringify(AGY_WRITTEN), 0o640);
    const config = antigravityMcpConfig(file);
    await run(
      config.add(place("kb"), {
        type: "http",
        url: "https://kb.example.test/mcp",
        headers: { Authorization: "Bearer synthetic" },
      }),
    );
    await run(
      config.add(place("fmt"), {
        type: "stdio",
        command: "fmt-mcp",
        env: { A: "1" },
      }),
    );
    const written = JSON.parse(await readFile(file, "utf8"));
    expect(written).toEqual({
      ...AGY_WRITTEN,
      mcpServers: {
        ...AGY_WRITTEN.mcpServers,
        kb: {
          serverUrl: "https://kb.example.test/mcp",
          headers: { Authorization: "Bearer synthetic" },
        },
        fmt: { command: "fmt-mcp", env: { A: "1" } },
      },
    });
    expect((await stat(file)).mode & 0o777).toBe(0o640);

    await run(config.remove(place("kb")));
    await run(config.remove(place("fmt")));
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(AGY_WRITTEN);
    expect(await readdir(dirname(file))).toEqual(["mcp_config.json"]);
  });

  it("creates the file owner-only when agy has none yet", async () => {
    await run(
      antigravityMcpConfig(file).add(place("lint"), {
        type: "stdio",
        command: "lint-mcp",
      }),
    );
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      mcpServers: { lint: { command: "lint-mcp" } },
    });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("writes concurrent adds one after the other, so neither is lost", async () => {
    const config = antigravityMcpConfig(file);
    await run(
      Effect.all(
        ["a", "b", "c", "d"].map((name) =>
          config.add(place(name), { type: "stdio", command: `${name}-mcp` }),
        ),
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

  it("never writes over a file it can't parse, and says so without its content", async () => {
    for (const broken of [
      '{"mcpServers": {"docs": {"serverUrl": "https://x.example.test", "headers": {"K": "synthetic-secret"',
      '["not", "an", "object"]',
      '{"mcpServers": ["synthetic-secret"]}',
    ]) {
      await seed(broken);
      const config = antigravityMcpConfig(file);
      const errors = [
        await fail(config.list({ checkSignIn: false })),
        await fail(config.add(place("kb"), { type: "stdio", command: "kb" })),
        await fail(config.remove(place("docs"))),
      ];
      for (const error of errors) expect(error.message).not.toContain("synthetic-secret");
      expect(await readFile(file, "utf8")).toBe(broken);
      expect(await readdir(dirname(file))).toEqual(["mcp_config.json"]);
    }
  });

  it("refuses SSE, which Antigravity can't connect to, and a server it doesn't have", async () => {
    await seed(JSON.stringify(AGY_WRITTEN));
    const config = antigravityMcpConfig(file);
    await fail(
      config.add(place("old"), {
        type: "sse",
        url: "https://old.example.test/sse",
      }),
    );
    await fail(config.remove(place("missing")));
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(AGY_WRITTEN);
  });
});
