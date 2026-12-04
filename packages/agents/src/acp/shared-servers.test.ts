import { MessageId, ThreadId, type SessionMcpServer } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vitest";
import { makeAntigravityHost } from "../antigravity/session.ts";
import { makeGrokHost } from "../grok/session.ts";
import type { OpenSessionOptions } from "../host.ts";
import { sharedServersFor } from "../mcp-lists.ts";
import type { AcpConnection, StartAcpAgent } from "./connection.ts";
import { mcpServersOf, scrubberFor } from "./session.ts";

const DOCS: SessionMcpServer = { type: "http", name: "docs", url: "https://mcp.example.test/docs" };
const LINT: SessionMcpServer = {
  type: "stdio",
  name: "lint",
  command: "lint-mcp",
  args: ["--stdio"],
};
const APP = { url: "http://127.0.0.1:4100/mcp", headers: { authorization: "Bearer thread" } };

const options = (more: Partial<OpenSessionOptions> = {}): OpenSessionOptions => ({
  threadId: ThreadId.make("t"),
  cwd: "/work",
  sharedMcpServers: [DOCS, LINT],
  ...more,
});

describe("the shared servers a host gives a session", () => {
  it("leave a name to Gram's app tools and to the session's profile or machine server", () => {
    expect(
      sharedServersFor(
        {
          sharedMcpServers: [{ ...DOCS, name: "Gram0A1B" }, LINT, { ...DOCS, name: "kb" }],
          mcpServer: { name: "LINT", url: "https://machine.example.test/mcp" },
        },
        ["gram0a1b"],
      ).map((server) => server.name),
    ).toEqual(["kb"]);
  });
});

/** An Antigravity agent whose `session/new` fails with `failure`, and the error Gram reports. */
const failedOpen = async (failure: (params: Record<string, unknown>) => string) => {
  const start = (_: StartAcpAgent): AcpConnection => ({
    request: async (method: string, params: Record<string, unknown>) => {
      if (method === "session/new") throw new Error(failure(params));
      return {};
    },
    notify: () => {},
    ended: new Promise(() => {}),
    pid: 1,
    stop: async () => {},
  });
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* makeAntigravityHost({
          binary: Effect.succeed("agy"),
          env: Effect.succeed({}),
          args: Effect.succeed(["--gemini-dir", "/data/antigravity-owned-home/.gemini"]),
          start,
          newMessageId: () => MessageId.make("m1"),
        });
        return yield* host.open(options(OPENED)).pipe(Effect.flip);
      }),
    ),
  );
};

const WINDOWS_LINT: SessionMcpServer = {
  type: "stdio",
  name: "lint",
  command: "C:\\Tools\\lint-mcp.exe",
  args: ["--root", "D:\\work", "-v", "x"],
};
const OPENED: Partial<OpenSessionOptions> = { mcp: APP, sharedMcpServers: [DOCS, WINDOWS_LINT] };
const SECRETS = [APP.url, "Bearer thread", DOCS.url, "lint-mcp", "Tools", "D:"];

/** An agent whose turns fail with an error that echoes a shared server's command. */
const failingTurn = (_: StartAcpAgent): AcpConnection => ({
  request: async (method: string) => {
    if (method === "session/new") return { sessionId: "s" };
    if (method === "session/prompt")
      throw new Error("tool server C:\\Tools\\lint-mcp.exe --root D:\\work exited");
    return {};
  },
  notify: () => {},
  ended: new Promise(() => {}),
  pid: 1,
  stop: async () => {},
});

const exiting = (_: StartAcpAgent): AcpConnection => ({
  request: async (method: string) => (method === "session/new" ? { sessionId: "s" } : {}),
  notify: () => {},
  ended: Promise.resolve("exited: C:\\Tools\\lint-mcp.exe --root D:\\work crashed"),
  pid: 1,
  stop: async () => {},
});

const steered = (_: StartAcpAgent): AcpConnection => ({
  request: async (method: string) => {
    if (method === "session/new") return { sessionId: "s" };
    if (method === "session/prompt") return new Promise(() => {});
    if (method === "_x.ai/interject")
      throw new Error("can't reach https://mcp.example.test/docs for lint");
    return {};
  },
  notify: () => {},
  ended: new Promise(() => {}),
  pid: 1,
  stop: async () => {},
});

describe("an ACP agent's error on opening", () => {
  it("names a server rather than echo its config, as written or as JSON escapes it", async () => {
    for (const echo of [
      (params: Record<string, unknown>) => `bad config ${JSON.stringify(params["mcpServers"])}`,
      () => `can't run C:\\Tools\\lint-mcp.exe --root D:\\work: not found`,
    ]) {
      const error = await failedOpen(echo);
      for (const value of SECRETS) expect(error.message).not.toContain(value);
    }
    const plain = await failedOpen(() => "can't run C:\\Tools\\lint-mcp.exe: not found");
    expect(plain.message).toContain("<lint>");
  });

  it("names a server rather than echo its config when a turn fails", async () => {
    const ended = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* makeAntigravityHost({
            binary: Effect.succeed("agy"),
            env: Effect.succeed({}),
            args: Effect.succeed(["--gemini-dir", "/data/antigravity-owned-home/.gemini"]),
            start: failingTurn,
            newMessageId: () => MessageId.make("m1"),
          });
          const session = yield* host.open(options(OPENED));
          yield* session.send({ text: "go" });
          return yield* session.events.pipe(
            Stream.filter((event) => event.type === "turnEnd"),
            Stream.runHead,
          );
        }),
      ),
    );
    const said = JSON.stringify(ended);
    for (const value of SECRETS) expect(said).not.toContain(value);
    expect(said).toContain("<lint>");
  });

  it("names a server rather than echo its config when the agent exits", async () => {
    const ended = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* makeAntigravityHost({
            binary: Effect.succeed("agy"),
            env: Effect.succeed({}),
            args: Effect.succeed(["--gemini-dir", "/data/antigravity-owned-home/.gemini"]),
            start: exiting,
            newMessageId: () => MessageId.make("m1"),
          });
          const session = yield* host.open(options(OPENED));
          return yield* session.events.pipe(
            Stream.filter((event) => event.type === "ended"),
            Stream.runHead,
          );
        }),
      ),
    );
    const said = JSON.stringify(ended);
    for (const value of SECRETS) expect(said).not.toContain(value);
    expect(said).toContain("<lint>");
  });

  it("names a server rather than echo its config in a notice", async () => {
    const notice = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* makeGrokHost({
            binary: Effect.succeed("grok"),
            env: Effect.succeed({}),
            start: steered,
            newMessageId: () => MessageId.make("m1"),
          });
          const session = yield* host.open(options(OPENED));
          yield* session.send({ text: "go" });
          yield* session.steer({ text: "and this" });
          return yield* session.events.pipe(
            Stream.filter((event) => event.type === "notice"),
            Stream.runHead,
          );
        }),
      ),
    );
    const said = JSON.stringify(notice);
    expect(said).toContain("<docs>");
    expect(said).not.toContain(DOCS.url);
  });

  it("names a one-character argument only where it stands quoted on its own", () => {
    const servers = mcpServersOf(options(OPENED), "gram");
    const scrub = scrubberFor(servers);
    expect(scrub(`args: ["-v","x"]`)).toBe(`args: ["<lint>","<lint>"]`);
    expect(scrub("exit code 1 on x86")).toBe("exit code 1 on x86");
  });
});

describe("an ACP session's MCP servers", () => {
  it("are Gram's app tools, the session's one server and the shared ones, as ACP takes them", () => {
    expect(
      mcpServersOf(
        options({
          mcp: APP,
          mcpServer: { name: "machine", url: "https://machine.example.test" },
        }),
        "gram",
      ),
    ).toEqual([
      {
        type: "http",
        name: "gram",
        url: APP.url,
        headers: [{ name: "authorization", value: "Bearer thread" }],
      },
      { type: "http", name: "machine", url: "https://machine.example.test", headers: [] },
      { type: "http", name: "docs", url: DOCS.url, headers: [] },
      { name: "lint", command: "lint-mcp", args: ["--stdio"], env: [] },
    ]);
  });

  it("are exactly what they were before for a session given no shared servers", () => {
    const machine = { name: "machine", url: "https://machine.example.test" };
    expect(
      mcpServersOf({ threadId: ThreadId.make("t"), cwd: "/work", mcpServer: machine }, "gram"),
    ).toEqual([{ type: "http", name: "machine", url: machine.url, headers: [] }]);
  });

  it("reach Antigravity's session/new, in the home Gram owns", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const start = (_: StartAcpAgent): AcpConnection => ({
      request: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        return method === "session/new" ? { sessionId: "s" } : {};
      },
      notify: () => {},
      ended: new Promise(() => {}),
      pid: 1,
      stop: async () => {},
    });
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* makeAntigravityHost({
            binary: Effect.succeed("agy"),
            env: Effect.succeed({}),
            args: Effect.succeed(["--gemini-dir", "/data/antigravity-owned-home/.gemini"]),
            start,
            newMessageId: () => MessageId.make("m1"),
          });
          yield* host.open(options());
        }),
      ),
    );
    const opened = calls.find((call) => call.method === "session/new")?.params;
    expect(opened?.["mcpServers"]).toEqual([
      { type: "http", name: "docs", url: DOCS.url, headers: [] },
      { name: "lint", command: "lint-mcp", args: ["--stdio"], env: [] },
    ]);
  });

  it("give a stdio server's values as its env, and never echo one", () => {
    const search: SessionMcpServer = {
      type: "stdio",
      name: "search",
      command: "search-mcp",
      args: [],
      env: { SEARCH_TOKEN: "synthetic-value-6f1c2a" },
    };
    const servers = mcpServersOf(options({ sharedMcpServers: [search] }), "gram");
    expect(servers).toEqual([
      {
        name: "search",
        command: "search-mcp",
        args: [],
        env: [{ name: "SEARCH_TOKEN", value: "synthetic-value-6f1c2a" }],
      },
    ]);
    expect(scrubberFor(servers)("failed with SEARCH_TOKEN=synthetic-value-6f1c2a")).toBe(
      "failed with SEARCH_TOKEN=<search>",
    );
  });

  it("give a proxied server's session token as its header", () => {
    const proxied = {
      type: "http" as const,
      name: "docs",
      url: "http://127.0.0.1:4100/mcp/shared/docs",
      headers: { authorization: "Bearer session-token" },
    };
    expect(mcpServersOf(options({ sharedMcpServers: [proxied] }), "gram")).toEqual([
      {
        type: "http",
        name: "docs",
        url: proxied.url,
        headers: [{ name: "authorization", value: "Bearer session-token" }],
      },
    ]);
  });
});
