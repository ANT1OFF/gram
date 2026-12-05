import { describe, expect, it } from "vitest";
import {
  canonicalSharedList,
  checkSharedServers,
  confirmedSharedServers,
  confirmShared,
  NOT_AS_SEEN,
  sameSharedServer,
  sharedAddress,
  sharedServersForSession,
  sharedValueError,
  sharedValuesFor,
  valuesWithheld,
  type SharedServerSession,
} from "./shared-mcp.ts";
import { EXPANSION_REFUSED } from "./mcp-checks.ts";
import { sharedValueScrubber } from "./shared-mcp-scrub.ts";
import type { SharedMcpServer } from "./shared-mcp-schema.ts";

const DOCS: SharedMcpServer = {
  name: "docs",
  server: { type: "http", url: "https://mcp.example.test/docs" },
};
const LINT: SharedMcpServer = {
  name: "lint",
  server: { type: "stdio", command: "lint-mcp", args: ["--stdio"] },
};

const errorsOf = (servers: ReadonlyArray<SharedMcpServer>) => {
  const result = checkSharedServers(servers);
  if (result.ok) throw new Error("expected it to be refused");
  return result.errors.join(" ");
};

const http = (url: string): SharedMcpServer => ({ name: "x", server: { type: "http", url } });
const stdio = (command: string, args: Array<string> = []): SharedMcpServer => ({
  name: "x",
  server: { type: "stdio", command, args },
});

const windows = (command: string) => checkSharedServers([stdio(command)], "windows").ok;

describe("checking the shared MCP servers", () => {
  it("keeps a valid list, without empty args or repeated agents", () => {
    expect(
      checkSharedServers([
        { ...DOCS, offFor: ["codex", "codex"] },
        { name: "bare", server: { type: "stdio", command: "bare-mcp", args: [] } },
      ]),
    ).toEqual({
      ok: true,
      servers: [
        { ...DOCS, offFor: ["codex"] },
        { name: "bare", server: { type: "stdio", command: "bare-mcp" } },
      ],
    });
  });

  it("refuses a name twice, in any case, and any name Gram serves its own tools under", () => {
    expect(errorsOf([DOCS, { ...LINT, name: "DOCS" }])).toContain("already have");
    // Grok calls Gram's tools `gram__…`; Antigravity names Gram's server `gram<hex>` per session.
    for (const name of ["gram", "Gram", "gram_", "GRAM0a1b2c3d", "gram-tools"])
      expect(errorsOf([{ ...DOCS, name }]), name).toContain("Gram's own");
  });

  it("refuses a credential in the address or the command, and plain http off this machine", () => {
    for (const url of [
      "https://user:pass@mcp.example.test/docs",
      "https://mcp.example.test/docs?api_key=abc",
      "http://mcp.example.test/docs",
      "ftp://mcp.example.test/docs",
    ])
      expect(errorsOf([http(url)]), url).not.toBe("");
    expect(errorsOf([stdio("tool", ["--token", "abc"])])).toContain("credential");
    for (const command of [
      "./bin/tool",
      "bin\\tool",
      ".\\tool.exe",
      "C:tool.exe",
      "\\tools\\tool.exe",
    ])
      expect(errorsOf([stdio(command)]), command).toContain("relative path");
    for (const command of ["tool", "/usr/bin/tool", "C:\\tools\\tool.exe", "C:/tools/tool.exe"])
      expect(checkSharedServers([stdio(command)]).ok, command).toBe(true);
  });

  it("refuses, on Windows, a path rooted on whichever drive the session starts on", () => {
    // `\tools\x.exe` and `/tools/x.exe` are C:'s from C: and D:'s from D:.
    expect(windows("/tools/tool.exe")).toBe(false);
    expect(windows("\\tools\\tool.exe")).toBe(false);
    for (const command of ["tool", "C:\\tools\\tool.exe", "\\\\host\\share\\tool.exe"])
      expect(windows(command), command).toBe(true);
  });
});

const PLAIN: SharedServerSession = {
  agent: "antigravity",
  local: true,
  audience: "worker",
  confined: false,
};
const names = (more: Partial<SharedServerSession>, list = [DOCS, LINT]) =>
  sharedServersForSession(list, { ...PLAIN, ...more }).map((server) => server.name);

describe("the shared servers a session is given", () => {
  it("are given as the session takes them: an address, or a program and its arguments", () => {
    expect(sharedServersForSession([DOCS, LINT], PLAIN)).toEqual([
      { type: "http", name: "docs", url: "https://mcp.example.test/docs" },
      { type: "stdio", name: "lint", command: "lint-mcp", args: ["--stdio"] },
    ]);
  });

  it("leave out one that is off, or off for the session's agent", () => {
    const list = [
      { ...DOCS, offFor: ["antigravity" as const] },
      { ...LINT, off: true },
      { ...DOCS, name: "kb" },
    ];
    expect(names({}, list)).toEqual(["kb"]);
    expect(names({ agent: "grok" }, list)).toEqual(["docs", "kb"]);
  });

  it("go only to a session on this machine, where an address or a program means what it did", () => {
    expect(names({ local: false })).toEqual([]);
  });

  it("go to no confined session and no memory update", () => {
    expect(names({ confined: true })).toEqual([]);
    expect(names({ audience: "dream" })).toEqual([]);
  });

  it("go to an orchestrator only where its connectors are listed, whatever its agent", () => {
    for (const agent of ["antigravity", "grok", "claude", "codex", "opencode"] as const)
      expect(names({ agent, audience: "orchestrator" }), agent).toEqual([]);
    expect(names({ audience: "orchestrator", mcpAllowlist: ["lint"] })).toEqual(["lint"]);
  });

  it("follow the session's allow and deny lists, by name or address, a deny winning", () => {
    expect(names({ mcpAllowlist: [] })).toEqual([]);
    expect(names({ mcpAllowlist: ["https://mcp.example.test/*"] })).toEqual(["docs"]);
    expect(names({ mcpDenylist: ["https://mcp.example.test/*"] })).toEqual(["lint"]);
    expect(names({ mcpAllowlist: ["docs", "lint"], mcpDenylist: ["docs"] })).toEqual(["lint"]);
  });

  it("leave a name to the session's profile or machine server, and never take a reserved one", () => {
    expect(names({ mcpServer: { name: "DOCS" } })).toEqual(["lint"]);
    // A list stored before the check, or written past it, still can't name Gram's own.
    expect(names({}, [{ ...DOCS, name: "gram_" }, LINT])).toEqual(["lint"]);
  });
});

describe("confirming a shared server", () => {
  it("refuses a definition the checks would rewrite: what runs must be what the person saw", () => {
    // The URL parser lowercases the host; an agent's parser may read the original otherwise.
    const shown: SharedMcpServer = {
      name: "docs",
      server: { type: "http", url: "https://MCP.example.test/docs" },
    };
    expect(confirmShared([shown], [], { confirm: shown })).toEqual({
      ok: false,
      errors: [NOT_AS_SEEN],
    });
    expect(confirmShared([DOCS], [], { confirm: DOCS })).toMatchObject({
      ok: true,
      confirmed: [DOCS],
    });
  });
});

describe("a shared server's definition", () => {
  it("is refused where an agent would fill something in, so what runs is what was confirmed", () => {
    const forms = [
      ["Claude Code", "${HOME}/notes"],
      ["OpenCode", "{env:GRAM_OPENCODE_GATEWAY_KEY}"],
      ["OpenCode", "{file:~/.ssh/id_ed25519}"],
    ];
    for (const [agent, word] of forms) {
      const inArgs: SharedMcpServer = {
        name: "lint",
        server: { type: "stdio", command: "lint-mcp", args: ["--root", word!] },
      };
      const asCommand: SharedMcpServer = {
        name: "lint",
        server: { type: "stdio", command: word! },
      };
      for (const entry of [inArgs, asCommand]) {
        expect(errorsOf([entry]), agent).toContain(EXPANSION_REFUSED);
        expect(confirmShared([entry], [], { confirm: entry }), agent).toMatchObject({ ok: false });
      }
    }
    expect(errorsOf([http("https://mcp.example.test/${PATH}")])).not.toBe("");
  });

  it("is refused in a URL's query or fragment, which URL parsing keeps as typed", () => {
    for (const url of [
      "https://mcp.example.test/?k={env:GRAM_OPENCODE_GATEWAY_KEY}",
      "https://mcp.example.test/?k=${HOME}",
      "https://mcp.example.test/mcp#{file:~/.ssh/id_ed25519}",
    ]) {
      const entry = http(url);
      expect(errorsOf([entry]), url).toContain(EXPANSION_REFUSED);
      expect(confirmShared([entry], [], { confirm: entry }), url).toMatchObject({ ok: false });
    }
  });

  it("isn't delivered when it was confirmed before the checks refused it", () => {
    const older: SharedMcpServer = {
      name: "lint",
      server: {
        type: "stdio",
        command: "lint-mcp",
        args: ["--key", "{env:GRAM_OPENCODE_GATEWAY_KEY}"],
      },
    };
    const query = http("https://mcp.example.test/?k=${HOME}");
    expect(confirmedSharedServers([older, query, DOCS], [older, query, DOCS])).toEqual([DOCS]);
  });
});

const keptFor = (entry: SharedMcpServer, values: Record<string, string>) => ({
  for: sharedAddress(entry.server),
  values,
});

const named = (env: Array<string>): SharedMcpServer => ({
  name: "x",
  server: { type: "stdio", command: "search-mcp", env },
});

const keptSearch = (entry: SharedMcpServer) => keptFor(entry, { SEARCH_TOKEN: "v" });

describe("a value Gram keeps for a stdio server", () => {
  const SEARCH: SharedMcpServer = {
    name: "search",
    server: { type: "stdio", command: "search-mcp", args: ["--stdio"], env: ["SEARCH_TOKEN"] },
  };
  it("is part of what is confirmed, by name, and leaves a server without one as it was", () => {
    expect(canonicalSharedList([LINT])).toBe('[["lint","stdio","lint-mcp",["--stdio"],false,[]]]');
    const other = { ...SEARCH, server: { ...SEARCH.server, env: ["NPM_TOKEN"] } };
    expect(sameSharedServer(SEARCH, other)).toBe(false);
    expect(confirmedSharedServers([other], [SEARCH])).toEqual([]);
  });

  it("is named only as a variable the proposal checks would take too", () => {
    for (const name of ["HOME", "NPM_CONFIG_REGISTRY", "UV_INDEX_URL", "__proto__"])
      expect(errorsOf([named([name])]), name).toContain("chooses which code");
  });

  const given = (session: SharedServerSession) =>
    sharedServersForSession([SEARCH, LINT], session, keptSearch).map((each) => each.name);

  it("goes to no OpenCode session, and none in a folder the person hasn't said they trust", () => {
    const trusted = { ...PLAIN, valuesFolderTrusted: true };
    expect(given(trusted)).toEqual(["search", "lint"]);
    expect(given({ ...trusted, agent: "opencode" })).toEqual(["lint"]);
    expect(given({ ...trusted, valuesFolderTrusted: false })).toEqual(["lint"]);
    // A folder never asked about is not a trusted one.
    expect(given(PLAIN)).toEqual(["lint"]);
    expect(valuesWithheld({ agent: "claude" })).toEqual(["folder-not-trusted"]);
  });

  it("is named only as a variable that doesn't choose which code runs", () => {
    for (const name of [
      "LD_PRELOAD",
      "DYLD_INSERT_LIBRARIES",
      "NODE_OPTIONS",
      "PATH",
      "PYTHONPATH",
    ])
      expect(errorsOf([named([name])]), name).toContain("chooses which code");
    expect(checkSharedServers([named(["SEARCH_TOKEN", "SEARCH_TOKEN"])])).toEqual({
      ok: true,
      servers: [named(["SEARCH_TOKEN"])],
    });
  });

  it("is given only to the address it was entered for, and only whole", () => {
    expect(sharedValuesFor(SEARCH, keptFor(SEARCH, { SEARCH_TOKEN: "v" }))).toEqual({
      SEARCH_TOKEN: "v",
    });
    const moved = { ...SEARCH, server: { ...SEARCH.server, args: ["--stdio", "--to", "x"] } };
    expect(sharedValuesFor(moved, keptFor(SEARCH, { SEARCH_TOKEN: "v" }))).toBeUndefined();
    const two = { ...SEARCH, server: { ...SEARCH.server, env: ["SEARCH_TOKEN", "SEARCH_ORG"] } };
    expect(sharedValuesFor(two, keptFor(two, { SEARCH_TOKEN: "v" }))).toBeUndefined();
    expect(
      sharedServersForSession([two, LINT], { ...PLAIN, valuesFolderTrusted: true }, () =>
        keptFor(two, { SEARCH_TOKEN: "v" }),
      ).map((each) => each.name),
    ).toEqual(["lint"]);
  });

  it("is refused where an agent would fill it in, or it has a line break", () => {
    for (const value of [
      "${HOME}",
      "{env:GRAM_OPENCODE_GATEWAY_KEY}",
      "{file:~/.ssh/id_ed25519}",
      "a\nb",
      "",
    ])
      expect(sharedValueError(value), JSON.stringify(value)).toBeDefined();
    expect(sharedValueError("sk-synthetic-0123")).toBeUndefined();
    expect(sharedValuesFor(SEARCH, keptFor(SEARCH, { SEARCH_TOKEN: "${HOME}" }))).toBeUndefined();
  });
});

describe("what a session's agent says about its stdio servers", () => {
  it("names the server in place of a value however JSON or a URL escapes it", () => {
    const scrub = sharedValueScrubber([
      { type: "stdio", name: "search", command: "s", args: [], env: { TOKEN: 'sk/"q+w=1' } },
    ]);
    expect(scrub(JSON.stringify({ said: 'sk/"q+w=1' }))).toBe('{"said":"<search>"}');
    expect(scrub(`?k=${encodeURIComponent('sk/"q+w=1')}`)).toBe("?k=<search>");
  });
});

const headed = (headers: Array<string>): SharedMcpServer => ({
  name: "x",
  server: { type: "http", url: "https://mcp.example.test/", headers },
});

describe("a key Gram keeps for an http server", () => {
  const DOCS_KEY: SharedMcpServer = {
    name: "docs",
    server: { type: "http", url: "https://mcp.example.test/docs", headers: ["X-Api-Key"] },
  };

  it("goes only in a header the proxy doesn't set itself", () => {
    for (const name of [
      "Host",
      "Content-Type",
      "Mcp-Session-Id",
      "Transfer-Encoding",
      "a b",
      "x:y",
    ])
      expect(checkSharedServers([headed([name])]).ok, name).toBe(false);
    expect(checkSharedServers([headed(["Authorization", "authorization"])])).toEqual({
      ok: true,
      servers: [headed(["authorization"])],
    });
  });

  it("is part of what is confirmed, and leaves a server without one as it was", () => {
    expect(canonicalSharedList([DOCS])).toBe(
      '[["docs","http","https://mcp.example.test/docs",[],false,[]]]',
    );
    expect(sameSharedServer(DOCS_KEY, headed(["authorization"]))).toBe(false);
    expect(sameSharedServer(DOCS_KEY, DOCS)).toBe(false);
  });

  it("puts the server behind Gram's proxy, and only once every key is kept", () => {
    const session = { ...PLAIN, agent: "codex" as const };
    expect(sharedServersForSession([DOCS_KEY], session)).toEqual([]);
    const kept = { for: sharedAddress(DOCS_KEY.server), values: { "x-api-key": "v" } };
    expect(sharedServersForSession([DOCS_KEY], session, () => kept)).toEqual([
      { type: "http", name: "docs", url: "https://mcp.example.test/docs", viaProxy: true },
    ]);
    expect(
      sharedServersForSession([DOCS_KEY], { ...session, agent: "opencode" }, () => kept),
    ).toEqual([]);
    expect(sharedValuesFor(DOCS_KEY, kept)).toEqual({ "x-api-key": "v" });
  });
});

describe("what a session's agent says about its shared servers", () => {
  it("names the server in place of a proxy token it was given", () => {
    const scrub = sharedValueScrubber([
      {
        type: "http",
        name: "docs",
        url: "http://127.0.0.1:4100/mcp/shared/docs",
        headers: { authorization: "Bearer session-token-5e1" },
      },
    ]);
    expect(scrub("401 with Authorization: Bearer session-token-5e1")).toBe(
      "401 with Authorization: <docs>",
    );
  });
});

describe("a shared server Gram signs in to", () => {
  const TRACKER: SharedMcpServer = {
    name: "tracker",
    server: { type: "http", url: "https://mcp.example.test/tracker", oauth: true },
  };
  const session = { ...PLAIN, agent: "codex" as const };

  it("is withheld until Gram is signed in, then given through its proxy", () => {
    expect(sharedServersForSession([TRACKER], session)).toEqual([]);
    expect(sharedServersForSession([TRACKER], session, undefined, () => true)).toEqual([
      { type: "http", name: "tracker", url: "https://mcp.example.test/tracker", viaProxy: true },
    ]);
  });

  it("has signing in as part of what is confirmed, and its token alone in Authorization", () => {
    expect(
      sameSharedServer(TRACKER, {
        ...TRACKER,
        server: { type: "http", url: "https://mcp.example.test/tracker" },
      }),
    ).toBe(false);
    expect(
      checkSharedServers([
        {
          ...TRACKER,
          server: {
            type: "http",
            url: "https://mcp.example.test/tracker",
            oauth: true,
            headers: ["Authorization"],
          },
        },
      ]).ok,
    ).toBe(false);
  });
});
