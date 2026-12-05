import {
  chmod,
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
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { antigravityMcpConfig, antigravityMcpConfigFile } from "./mcp-config.ts";
import { editServers } from "./json-servers-edit.ts";

let home: string;
let file: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "gram-r2-"));
  file = antigravityMcpConfigFile(home);
});
afterEach(() => rm(home, { recursive: true, force: true }));

const place = (name: string) => ({ cwd: "/work", scope: "user" as const, name });
const run = <A, E>(e: Effect.Effect<A, E>) => Effect.runPromise(e);
const outcome = <A, E>(e: Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.match(e, {
      onFailure: (err) => `FAIL: ${(err as { message?: string }).message}`,
      onSuccess: () => "OK",
    }),
  );
const stdio = (command: string) => ({ type: "stdio" as const, command });
const seed = async (content: string, mode = 0o640) => {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content, { mode });
};

describe("r2 probes", () => {
  it("lead1: chmod in the window", async () => {
    await seed('{"mcpServers":{}}', 0o644);
    const config = antigravityMcpConfig(file, {
      beforeCommit: () => chmod(file, 0o600),
    });
    const r = await outcome(config.add(place("a"), stdio("a")));
    console.log("lead1 result", r, ((await stat(file)).mode & 0o777).toString(8));
  });

  it("lead1b: chmod before the click (not in window)", async () => {
    await seed('{"mcpServers":{}}', 0o644);
    await chmod(file, 0o600);
    const config = antigravityMcpConfig(file);
    const r = await outcome(config.add(place("a"), stdio("a")));
    console.log("lead1b result", r, ((await stat(file)).mode & 0o777).toString(8));
  });

  it("lead2: folder absent at read, retargeted in window", async () => {
    const other = join(home, "elsewhere");
    await mkdir(other);
    const config = antigravityMcpConfig(file, {
      beforeCommit: async () => {
        // Gram has mkdir'd and resolved; now someone swaps the folder for a link elsewhere.
        await rm(dirname(file), { recursive: true });
        await symlink(other, dirname(file));
      },
    });
    const r = await outcome(config.add(place("a"), stdio("a")));
    let visible = "absent";
    try {
      visible = await readFile(file, "utf8");
    } catch {}
    console.log("lead2 result", r, "visible at path:", visible, "elsewhere:", await readdir(other));
  });

  it("lead2b: parent .gemini absent at read, config dir created as link in window", async () => {
    const other = join(home, "elsewhere");
    await mkdir(other);
    await writeFile(join(other, "mcp_config.json"), '{"mcpServers":{"theirs":{"command":"t"}}}');
    const config = antigravityMcpConfig(file, {
      beforeCommit: async () => {
        await rm(join(home, ".gemini"), { recursive: true });
        await mkdir(join(home, ".gemini"));
        await symlink(other, dirname(file));
      },
    });
    const r = await outcome(config.add(place("a"), stdio("a")));
    console.log("lead2b", r, await readFile(join(other, "mcp_config.json"), "utf8"));
  });

  it("mtime-preserving same-size content edit in window", async () => {
    await seed('{"mcpServers":{"a":{"command":"a"}}}');
    const config = antigravityMcpConfig(file, {
      beforeCommit: async () => {
        const s = await stat(file);
        await writeFile(file, '{"mcpServers":{"b":{"command":"b"}}}');
        await utimes(file, s.atime, s.mtime);
      },
    });
    const r = await outcome(config.add(place("c"), stdio("c")));
    console.log("inplace", r, await readFile(file, "utf8"));
  });

  it("file replaced by link in window", async () => {
    await seed('{"mcpServers":{}}');
    const managed = join(home, "managed.json");
    await writeFile(managed, '{"mcpServers":{"m":{"command":"m"}}}');
    const config = antigravityMcpConfig(file, {
      beforeCommit: async () => {
        await rm(file);
        await symlink(managed, file);
      },
    });
    const r = await outcome(config.add(place("c"), stdio("c")));
    console.log("link-in-window", r, (await lstat(file)).isSymbolicLink());
  });

  it("file deleted in window", async () => {
    await seed('{"mcpServers":{"x":{"command":"x"}}}');
    const config = antigravityMcpConfig(file, { beforeCommit: () => rm(file) });
    const r = await outcome(config.remove(place("x")));
    let v = "absent";
    try {
      v = await readFile(file, "utf8");
    } catch {}
    console.log("deleted-in-window", r, v);
  });

  it("hard-linked config", async () => {
    await seed('{"mcpServers":{}}');
    const { link } = await import("node:fs/promises");
    const other = join(home, "hard.json");
    await link(file, other);
    const r = await outcome(antigravityMcpConfig(file).add(place("c"), stdio("c")));
    console.log("hardlink", r, await readFile(other, "utf8"));
  });

  it("editor variants", () => {
    const cases: Array<[string, Parameters<typeof editServers>[1]]> = [
      ['{"mcpServers":{"a":1,"a":2}}', { kind: "remove", name: "a" }],
      ['{"mcpServers":{"a":1},"mcpServers":{"b":2}}', { kind: "add", name: "c", entry: { command: "c" } }],
      ['{"mcpServers":{"a":1},"mcpServers":{"b":2}}', { kind: "remove", name: "b" }],
      ['{"mcpServers":{"a":1},"mcpServers":{"b":2}}', { kind: "add", name: "a", entry: { command: "c" } }],
      ['{"mcpServers":{"a":"x\\"}{y"}}', { kind: "add", name: "c", entry: { command: "c" } }],
      ['{"mcpServers":{"a":[1,{"b":"]"}]}}', { kind: "add", name: "c", entry: { command: "c" } }],
      ['{"mcpServers":{"a\\u0062":1}}', { kind: "remove", name: "ab" }],
      ['{"mcpServers":{"a\\u0062":1}}', { kind: "add", name: "ab", entry: {} }],
      ['{"mcpServers" : { } }', { kind: "add", name: "c", entry: { command: "c" } }],
      ['{"mcpServers":{"a":1 , "b":2 }}', { kind: "remove", name: "b" }],
      ['{"mcpServers":{"a":1 , "b":2 }}', { kind: "remove", name: "a" }],
      ['﻿{"mcpServers":{}}', { kind: "add", name: "c", entry: {} }],
      ['{"x":{"mcpServers":{}},"mcpServers":{}}', { kind: "add", name: "c", entry: {} }],
      ['{"mcpServers":{"__proto__":{"command":"p"}}}', { kind: "add", name: "c", entry: {} }],
      ['{"mcpServers":{"__proto__":{"command":"p"}}}', { kind: "remove", name: "__proto__" }],
      ['{"mcpServers":{"a":1}}\n\n', { kind: "add", name: "c", entry: {} }],
      ['{\r\n  "mcpServers": {\r\n    "a": 1\r\n  }\r\n}\r\n', { kind: "add", name: "c", entry: { command: "c" } }],
      ['{"mcpServers":{"a":1e400}}', { kind: "add", name: "c", entry: {} }],
      ['{"mcpServers":{"a":-0}}', { kind: "add", name: "c", entry: {} }],
      ['{"mcpServers":{"a":-0, "b": 0}}', { kind: "remove", name: "b" }],
    ];
    for (const [text, edit] of cases) {
      let r: unknown;
      try {
        r = editServers(text, edit);
      } catch (e) {
        r = `THREW ${(e as Error).message}`;
      }
      console.log("edit", JSON.stringify(text), JSON.stringify(edit), "=>", JSON.stringify(r));
    }
  });
});

describe("r2 lead2 variants", () => {
  it("lead2c: config folder absent, .gemini is a link, retargeted in window", async () => {
    const realA = join(home, "realA");
    const realB = join(home, "realB");
    await mkdir(realA);
    await mkdir(join(realB, "config"), { recursive: true });
    await symlink(realA, join(home, ".gemini"));
    const config = antigravityMcpConfig(file, {
      beforeCommit: async () => {
        await rm(join(home, ".gemini"));
        await symlink(realB, join(home, ".gemini"));
      },
    });
    const r = await outcome(config.add(place("a"), stdio("a")));
    let visible = "absent";
    try {
      visible = await readFile(file, "utf8");
    } catch {}
    const listed = await run(antigravityMcpConfig(file).list({ checkSignIn: false }));
    console.log("lead2c", r, "at path:", visible, "listed:", listed.length, "realA:", await readdir(join(realA, "config")));
  });
  it("lead2d: folder present (link), retargeted in window", async () => {
    const realA = join(home, "realA");
    const realB = join(home, "realB");
    await mkdir(join(realA, "config"), { recursive: true });
    await mkdir(join(realB, "config"), { recursive: true });
    await symlink(realA, join(home, ".gemini"));
    const config = antigravityMcpConfig(file, {
      beforeCommit: async () => {
        await rm(join(home, ".gemini"));
        await symlink(realB, join(home, ".gemini"));
      },
    });
    const r = await outcome(config.add(place("a"), stdio("a")));
    console.log("lead2d", r, await readdir(join(realA, "config")), await readdir(join(realB, "config")));
  });
});
