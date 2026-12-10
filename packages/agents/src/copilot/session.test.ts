import { MessageId, ThreadId, type AgentEvent, type ApprovalRequest } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import type { AgentSession, OpenSessionOptions } from "../host.ts";
import { copilotLimits, makeCopilotHost } from "./host.ts";
import type { CopilotRuntimeTiming } from "./owned-runtime.ts";
import { copilotHome, prepareCopilotHome, type CopilotLaunch } from "./runtime.ts";
import { COPILOT_SIGN_IN_MESSAGE, GITHUB_MCP_SERVER, openCopilotSession } from "./session.ts";

type Json = Record<string, unknown>;

const folders: Array<string> = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** Synthetic credentials a Gram server's environment may carry for git work. */
const PERSON_ENV = {
  GH_TOKEN: "synthetic-gh-token",
  GITHUB_TOKEN: "synthetic-github-token",
  COPILOT_GITHUB_TOKEN: "synthetic-copilot-token",
  GITHUB_COPILOT_API_TOKEN: "synthetic-api-token",
  COPILOT_API_URL: "http://127.0.0.1:9/never",
  GH_CONFIG_DIR: "/person/.config/gh",
  COPILOT_HOME: "/person/.copilot",
  GITHUB_MCP_SERVER_TOKEN: "synthetic-mcp-token",
  GH_HOST: "github.example.invalid",
  GH_ENTERPRISE_TOKEN: "synthetic-enterprise-token",
};

/** A fake runtime (`runtime-fake.ts`) in a scratch folder of its own, signed in as `auth` says. */
const fakeLaunch = (
  auth: "user" | "gh-cli" | "none" = "user",
  extraEnv: Record<string, string> = {},
) => {
  const dir = mkdtempSync(join(tmpdir(), "gram-copilot-"));
  folders.push(dir);
  const shim = join(dir, "runtime-fake.js");
  const fake = pathToFileURL(join(import.meta.dirname, "runtime-fake.ts")).href;
  writeFileSync(
    shim,
    `import { runFakeRuntime } from ${JSON.stringify(fake)};\nrunFakeRuntime();\n`,
  );
  const record = join(dir, "record.jsonl");
  const launch: Omit<CopilotLaunch, "cwd"> = {
    runtimePath: shim,
    home: prepareCopilotHome(copilotHome(join(dir, "data"))),
    inheritedEnv: {
      PATH: process.env["PATH"],
      HOME: dir,
      ...PERSON_ENV,
      FAKE_COPILOT_RECORD: record,
      FAKE_COPILOT_AUTH: auth,
      ...extraEnv,
    },
  };
  const recorded = (): ReadonlyArray<Json> =>
    readFileSync(record, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as Json);
  const requests = (method: string) =>
    recorded()
      .filter((entry) => entry["kind"] === "request" && entry["method"] === method)
      .map((entry) => entry["params"] as Json);
  return { dir, launch, recorded, requests };
};

const optionsIn = (cwd: string, more: Partial<OpenSessionOptions> = {}): OpenSessionOptions => ({
  threadId: ThreadId.make("thread-1"),
  cwd,
  ...more,
});

let ids = 0;
const QUICK: CopilotRuntimeTiming = {
  pingEveryMs: 20,
  pingTimeoutMs: 300,
  stopGraceMs: 300,
  callTimeoutMs: 1_000,
};

const deps = (launch: Omit<CopilotLaunch, "cwd">) => ({
  launch,
  newMessageId: () => MessageId.make(`message-${++ids}`),
  timing: QUICK,
});

const hostOf = (fake: ReturnType<typeof fakeLaunch>) =>
  makeCopilotHost({
    runtimePath: Effect.succeed(fake.launch.runtimePath),
    home: fake.launch.home,
    inheritedEnv: Effect.succeed(fake.launch.inheritedEnv),
    workDir: fake.dir,
    newMessageId: () => MessageId.make(`message-${++ids}`),
    timing: QUICK,
  });

/** The session's events as they come, with a wait for the first one after `from` that matches. */
const watch = (session: AgentSession) =>
  Effect.gen(function* () {
    const seen: Array<AgentEvent> = [];
    const waiters = new Set<() => void>();
    yield* Effect.forkScoped(
      Stream.runForEach(session.events, (event) =>
        Effect.sync(() => {
          seen.push(event);
          for (const wake of waiters) wake();
        }),
      ),
    );
    const until = (match: (event: AgentEvent) => boolean, from = 0) =>
      Effect.promise(
        () =>
          new Promise<AgentEvent>((resolve) => {
            const look = () => {
              const found = seen.slice(from).find(match);
              if (found === undefined) return;
              waiters.delete(look);
              resolve(found);
            };
            waiters.add(look);
            look();
          }),
      );
    return { seen, until };
  });

const turnEnd = (event: AgentEvent) => event.type === "turnEnd";
const asking = (event: AgentEvent): event is Extract<AgentEvent, { type: "request" }> =>
  event.type === "request";

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

describe("Copilot session on a fake runtime", () => {
  it("starts the runtime in Gram's home, with no credential and no `gh` login of the person's", async () => {
    const fake = fakeLaunch();
    await run(
      Effect.gen(function* () {
        yield* openCopilotSession(
          deps(fake.launch),
          optionsIn(fake.dir, {
            mcp: { url: "http://127.0.0.1:1/mcp", headers: { authorization: "Bearer thread" } },
            instructions: "Work as a Gram worker.",
          }),
        );
      }),
    );
    const start = fake.recorded().find((entry) => entry["kind"] === "start") ?? {};
    const env = start["env"] as ReadonlyArray<string>;
    for (const name of [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "COPILOT_GITHUB_TOKEN",
      "GITHUB_COPILOT_API_TOKEN",
      "COPILOT_API_URL",
      "GITHUB_MCP_SERVER_TOKEN",
      "GH_HOST",
      "GH_ENTERPRISE_TOKEN",
    ])
      expect(env).not.toContain(name);
    expect(start["copilotHome"]).toBe(fake.launch.home.root);
    expect(start["ghConfigDir"]).toBe(fake.launch.home.ghConfig);
    expect(start["keytarOff"]).toBe("1");
    expect(start["args"]).toContain("--stdio");
    expect(start["args"]).not.toContain("--auth-token-env");

    const [created] = fake.requests("session.create");
    const mcp = created?.["mcp"] as Json | undefined;
    expect(mcp?.["disabledServers"]).toEqual([GITHUB_MCP_SERVER]);
    expect(mcp?.["servers"]).toEqual({
      gram: {
        type: "http",
        url: "http://127.0.0.1:1/mcp",
        headers: { authorization: "Bearer thread" },
      },
    });
    expect(JSON.stringify(created)).toContain("Work as a Gram worker.");
    expect(created?.["hooks"]).toMatchObject({
      enableRepositoryHooks: false,
      enableHostHooks: false,
    });
    expect(created?.["enableConfigDiscovery"]).toBe(false);
  });

  it("refuses someone else's code, before starting the runtime", async () => {
    const fake = fakeLaunch();
    const opened = await run(
      openCopilotSession(deps(fake.launch), optionsIn(fake.dir, { untrustedTree: true })).pipe(
        Effect.flip,
      ),
    );
    expect(opened.message).toContain("someone else's code");
    expect(existsSync(join(fake.dir, "record.jsonl"))).toBe(false);
  });

  it("gives up on a runtime that stops answering while the session opens", async () => {
    const fake = fakeLaunch("user", { FAKE_COPILOT_HANG: "session.create" });
    const opened = await run(
      openCopilotSession(deps(fake.launch), optionsIn(fake.dir)).pipe(Effect.flip),
    );
    expect(opened.message).toMatch(/didn't answer for 1 s/);
  });

  it("refuses a sign-in Gram didn't make, and none, before opening a session", async () => {
    for (const [auth, message] of [
      ["gh-cli", "Gram uses only the Copilot sign-in made in Gram"],
      ["none", COPILOT_SIGN_IN_MESSAGE],
    ] as const) {
      const fake = fakeLaunch(auth);
      const opened = await run(
        openCopilotSession(deps(fake.launch), optionsIn(fake.dir)).pipe(Effect.flip),
      );
      expect(opened).toMatchObject({
        _tag: "AgentUnavailable",
        agent: "copilot",
        reason: auth === "none" ? "not-logged-in" : "third-party-provider",
      });
      expect(opened.message).toContain(message);
      expect(fake.requests("session.create")).toEqual([]);
    }
  });

  it("turns off any MCP server the runtime loaded of its own, and keeps Gram's", async () => {
    const fake = fakeLaunch("user", { FAKE_COPILOT_MCP: `${GITHUB_MCP_SERVER},repo-config` });
    await run(
      openCopilotSession(
        deps(fake.launch),
        optionsIn(fake.dir, { mcp: { url: "http://127.0.0.1:1/mcp", headers: {} } }),
      ),
    );
    expect(fake.requests("session.mcp.disable").map((p) => p["serverName"])).toEqual([
      GITHUB_MCP_SERVER,
      "repo-config",
    ]);
  });

  it("refuses the session when one of the runtime's own MCP servers won't turn off", async () => {
    const fake = fakeLaunch("user", {
      FAKE_COPILOT_MCP: GITHUB_MCP_SERVER,
      FAKE_COPILOT_MCP_STUCK: GITHUB_MCP_SERVER,
    });
    const opened = await run(
      openCopilotSession(deps(fake.launch), optionsIn(fake.dir)).pipe(Effect.flip),
    );
    expect(opened.message).toBe(
      `Copilot kept MCP servers Gram didn't give it: ${GITHUB_MCP_SERVER}.`,
    );
  });

  it("ends the session, its turn failed, once the runtime dies mid-turn", async () => {
    const fake = fakeLaunch();
    const seen = await run(
      Effect.gen(function* () {
        const session = yield* openCopilotSession(deps(fake.launch), optionsIn(fake.dir));
        const events = yield* watch(session);
        yield* session.send({ text: "wait" });
        yield* events.until((e) => e.type === "chunk" && e.chunk.type === "text-delta");
        const start = fake.recorded().find((entry) => entry["kind"] === "start") ?? {};
        process.kill(start["pid"] as number, "SIGKILL");
        yield* events.until((e) => e.type === "ended");
        return events.seen;
      }),
    );
    expect(seen.find(turnEnd)).toMatchObject({ type: "turnEnd", reason: "error" });
    expect(seen.at(-1)).toMatchObject({ type: "ended" });
  });

  it("streams a turn's reasoning and text, and ends it with its usage", async () => {
    const fake = fakeLaunch();
    const seen = await run(
      Effect.gen(function* () {
        const session = yield* openCopilotSession(deps(fake.launch), optionsIn(fake.dir));
        const events = yield* watch(session);
        yield* session.send({ text: "hello" });
        yield* events.until(turnEnd);
        return events.seen;
      }),
    );
    const chunks = seen.flatMap((event) => (event.type === "chunk" ? [event.chunk] : []));
    expect(chunks.filter((c) => c.type === "reasoning-delta").map((c) => c.delta)).toEqual([
      "thinking",
    ]);
    expect(chunks.filter((c) => c.type === "text-delta").map((c) => c.delta)).toEqual([
      "Hi",
      " there",
    ]);
    expect(seen.find((event) => event.type === "usage")).toEqual({
      type: "usage",
      tokens: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2 },
      contextTokens: 120,
      contextWindow: 1000,
    });
    expect(seen.find(turnEnd)).toEqual({ type: "turnEnd", reason: "completed" });
  });

  it("asks before a command and gives the runtime the answer's scope", async () => {
    const fake = fakeLaunch();
    const seen = await run(
      Effect.gen(function* () {
        const session = yield* openCopilotSession(deps(fake.launch), optionsIn(fake.dir));
        const events = yield* watch(session);
        yield* session.send({ text: "run: git status" });
        const asked = yield* events.until(asking);
        const request = asking(asked) ? asked.request : undefined;
        expect(request).toMatchObject({
          kind: "approval",
          toolName: "shell",
          input: { command: "git status" },
          scopes: ["once", "session"],
        });
        const always = yield* session
          .respond(request?.id ?? ("" as ApprovalRequest["id"]), {
            kind: "approval",
            decision: "allow",
            scope: "always",
          })
          .pipe(Effect.flip);
        expect(always.message).toContain("no option");
        yield* session.respond(request?.id ?? ("" as ApprovalRequest["id"]), {
          kind: "approval",
          decision: "allow",
          scope: "session",
        });
        yield* events.until(turnEnd);
        return events.seen;
      }),
    );
    expect(
      fake.requests("session.permissions.handlePendingPermissionRequest")[0]?.["result"],
    ).toEqual({
      kind: "approve-for-session",
      approval: { kind: "commands", commandIdentifiers: ["git"] },
    });
    const outputs = seen.flatMap((e) =>
      e.type === "chunk" && e.chunk.type === "tool-output-available" ? [e.chunk] : [],
    );
    expect(outputs.map((c) => c.toolCallId)).toEqual(["call-1"]);
  });

  it("asks once about an outward command under the gate, whatever the mode, and passes a no on", async () => {
    const fake = fakeLaunch();
    const seen = await run(
      Effect.gen(function* () {
        const session = yield* openCopilotSession(
          deps(fake.launch),
          optionsIn(fake.dir, { permissionMode: "bypassPermissions", outwardGate: "all" }),
        );
        const events = yield* watch(session);
        yield* session.send({ text: "run: git push origin main" });
        const asked = yield* events.until(asking);
        const request = asking(asked) ? asked.request : undefined;
        expect(request).toMatchObject({ scopes: ["once"] });
        yield* session.respond(request?.id ?? ("" as ApprovalRequest["id"]), {
          kind: "approval",
          decision: "deny",
          scope: "once",
          message: "Not yet",
        });
        yield* events.until(turnEnd);
        return events.seen;
      }),
    );
    expect(
      fake.requests("session.permissions.handlePendingPermissionRequest")[0]?.["result"],
    ).toEqual({
      kind: "reject",
      feedback: "Not yet",
    });
    expect(seen.some((e) => e.type === "chunk" && e.chunk.type === "tool-output-error")).toBe(true);
  });

  it("reads inside the thread's folder without a card", async () => {
    const fake = fakeLaunch();
    const seen = await run(
      Effect.gen(function* () {
        const session = yield* openCopilotSession(deps(fake.launch), optionsIn(fake.dir));
        const events = yield* watch(session);
        yield* session.send({ text: `read: ${join(fake.dir, "README.md")}` });
        yield* events.until(turnEnd);
        return events.seen;
      }),
    );
    expect(seen.some((event) => event.type === "request")).toBe(false);
    expect(
      fake.requests("session.permissions.handlePendingPermissionRequest")[0]?.["result"],
    ).toEqual({
      kind: "approve-once",
    });
  });

  it("interrupts a turn through the runtime's abort", async () => {
    const fake = fakeLaunch();
    const ended = await run(
      Effect.gen(function* () {
        const session = yield* openCopilotSession(deps(fake.launch), optionsIn(fake.dir));
        const events = yield* watch(session);
        yield* session.send({ text: "wait" });
        yield* events.until((e) => e.type === "chunk" && e.chunk.type === "text-delta");
        yield* session.interrupt;
        return yield* events.until(turnEnd);
      }),
    );
    expect(ended).toEqual({ type: "turnEnd", reason: "interrupted" });
    expect(fake.requests("session.abort")).toHaveLength(1);
  });

  it("steers a running turn without stopping it", async () => {
    const fake = fakeLaunch();
    const seen = await run(
      Effect.gen(function* () {
        const session = yield* openCopilotSession(deps(fake.launch), optionsIn(fake.dir));
        const events = yield* watch(session);
        yield* session.send({ text: "wait" });
        yield* events.until((e) => e.type === "chunk" && e.chunk.type === "text-delta");
        yield* session.steer({ text: "also this" });
        yield* events.until(turnEnd);
        return events.seen;
      }),
    );
    const sends = fake.requests("session.send");
    expect(sends.map((send) => send["mode"])).toEqual([undefined, "immediate"]);
    expect(fake.requests("session.abort")).toEqual([]);
    expect(seen.find(turnEnd)).toEqual({ type: "turnEnd", reason: "completed" });
  });

  it("resumes a session by id, and forks one into a new id", async () => {
    const fake = fakeLaunch();
    const identities = await run(
      Effect.gen(function* () {
        const found: Array<AgentEvent> = [];
        for (const fork of [false, true]) {
          const session = yield* openCopilotSession(
            deps(fake.launch),
            optionsIn(fake.dir, { resumeId: "earlier", fork }),
          );
          const events = yield* watch(session);
          found.push(yield* events.until((e) => e.type === "identity"));
        }
        return found;
      }),
    );
    expect(identities.map((e) => (e.type === "identity" ? e.agentSessionId : ""))).toEqual([
      "earlier",
      "forked-earlier",
    ]);
    expect(fake.requests("sessions.fork").map((p) => p["sessionId"])).toEqual(["earlier"]);
    expect(fake.requests("session.resume").map((p) => p["sessionId"])).toEqual([
      "earlier",
      "forked-earlier",
    ]);
    expect(fake.requests("session.create")).toEqual([]);
  });

  it("ends a turn the runtime failed with its error", async () => {
    const fake = fakeLaunch();
    const ended = await run(
      Effect.gen(function* () {
        const session = yield* openCopilotSession(deps(fake.launch), optionsIn(fake.dir));
        const events = yield* watch(session);
        yield* session.send({ text: "fail" });
        return yield* events.until(turnEnd);
      }),
    );
    expect(ended).toEqual({ type: "turnEnd", reason: "error", error: "the model said no" });
  });
});

describe("Copilot host on a fake runtime", () => {
  it("lists the models the sign-in may use, with the efforts Gram can name", async () => {
    const models = await Effect.runPromise(hostOf(fakeLaunch()).listModels());
    expect(models).toEqual([
      {
        id: "gpt-test",
        displayName: "GPT Test",
        supportsEffort: true,
        efforts: ["low", "high"],
        inputModalities: ["text", "image"],
      },
    ]);
  });

  it("reads the monthly quota as readings that say what each stops", async () => {
    const limits = await Effect.runPromise(hostOf(fakeLaunch()).readSubscriptionLimits!);
    expect(limits).toEqual([
      {
        window: "monthly",
        quota: "premium_interactions",
        scope: "models",
        status: "warning",
        utilization: 0.95,
        resetsAt: Date.parse("2027-01-01T00:00:00.000Z"),
      },
    ]);
  });

  it("reads no quota or login, and opens nothing, on a sign-in Gram didn't make", async () => {
    const host = hostOf(fakeLaunch("gh-cli"));
    const limits = await Effect.runPromise(Effect.flip(host.readSubscriptionLimits!));
    expect(limits.reason).toBe("third-party-provider");
    const scope = await Effect.runPromise(Effect.flip(host.readAccountScope!));
    expect(scope.reason).toBe("third-party-provider");
    const gateway = await Effect.runPromise(
      Effect.flip(host.listModels({ profileId: "p-1" as never })),
    );
    expect(gateway.message).toContain("not a gateway");
  });
});

const snapshot = (remainingPercentage: number, resetDate?: string) => ({
  isUnlimitedEntitlement: false,
  entitlementRequests: 50,
  usedRequests: 0,
  remainingPercentage,
  overage: 0,
  overageAllowedWithExhaustedQuota: false,
  usageAllowedWithExhaustedQuota: false,
  ...(resetDate === undefined ? {} : { resetDate }),
});

describe("Copilot's monthly quota", () => {
  it("gives every quota the month's reset, scopes premium to its models, and drops completions", () => {
    const reset = "2027-01-01T00:00:00.000Z";
    expect(
      copilotLimits({
        chat: snapshot(100, reset),
        completions: snapshot(0),
        premium_interactions: snapshot(0),
      }),
    ).toEqual([
      {
        window: "monthly",
        quota: "chat",
        status: "allowed",
        utilization: 0,
        resetsAt: Date.parse(reset),
      },
      {
        window: "monthly",
        quota: "premium_interactions",
        scope: "models",
        status: "rejected",
        utilization: 1,
        resetsAt: Date.parse(reset),
      },
    ]);
  });
});
