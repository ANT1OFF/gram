import { describe, expect, it } from "@effect/vitest";
import type { ToolAudience } from "@gram/agents";
import {
  AppToolError,
  McpServerProposalCard,
  type ApprovalRequest,
  type ConfiguredServer,
  type ThreadId,
} from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { AppToolRegistry } from "../app-tools/registry.ts";
import {
  makeWorld,
  openOrchestrator,
  serverLayer,
  settle,
  spawn,
  waitReal,
  waitStatus,
  type Server,
  type World,
} from "../orchestration/test-harness.ts";
import type { ServerConfigShape } from "../config.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { answerAsMemberForTests } from "../embedding/ask-answer-kit.ts";
import { localAppHeadersForTests, LOCAL_APP_HEADER } from "../http/local-app.ts";
import { ConnectorConfigs } from "../rpc/handlers/connectors.ts";
import { makeRespondHandlers } from "../rpc/handlers/respond.ts";
import {
  APPROVE_IN_LOCAL_APP,
  asLocalAppAnswerForTests,
  DEPLOYMENT_APPROVAL,
} from "../runtime/answer-reach.ts";
import { AgentHosts } from "../runtime/agent-hosts.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { McpCli, type McpCliShape } from "./mcp-cli.ts";
import { mcpProposeAppToolsLayer } from "./mcp-propose.ts";

const TOOL = "mcp_server_propose";

/** A `claude mcp` stand-in: records each call; `configured` is what Claude Code's config holds. */
const fakeCli = () => {
  const calls: Array<ReadonlyArray<string>> = [];
  const configured: Array<ConfiguredServer> = [];
  /** Runs during each call, after it is recorded: whatever else happens while `claude` runs. */
  const during: { run: (args: ReadonlyArray<string>) => Effect.Effect<void> } = {
    run: () => Effect.void,
  };
  const cli: McpCliShape = {
    configured: () => Effect.sync(() => [...configured]),
    run: (args) =>
      Effect.sync(() => void calls.push([...args])).pipe(
        Effect.andThen(Effect.suspend(() => during.run(args))),
        Effect.as({ status: 0, stdout: "", stderr: "" }),
      ),
  };
  return { calls, configured, during, cli };
};

/** The orchestration world with the connectors' handlers and `mcp_server_propose` over it. */
const inMcp = <A, E>(
  body: (
    world: World,
    cli: ReturnType<typeof fakeCli>,
  ) => Effect.Effect<A, E, Server | ConnectorConfigs | Scope.Scope>,
  config: Partial<ServerConfigShape> = {},
) =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const cli = fakeCli();
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const server = serverLayer(world, config);
        const configs = ConnectorConfigs.layer.pipe(
          Layer.provide(server),
          Layer.provide(Layer.succeed(McpCli, cli.cli)),
        );
        const context = yield* Layer.build(
          mcpProposeAppToolsLayer().pipe(Layer.provideMerge(configs), Layer.provideMerge(server)),
        );
        return yield* body(world, cli).pipe(Effect.provide(context));
      }),
    );
  });

const call = (threadId: ThreadId, audience: ToolAudience, input: unknown) =>
  Effect.gen(function* () {
    const registry = yield* AppToolRegistry;
    const tool = registry.forTransport(threadId, audience).find((t) => t.descriptor.name === TOOL);
    if (tool === undefined) return yield* Effect.die(new Error(`${TOOL} isn't bound`));
    return yield* tool.run(input);
  });

const cardIn = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const [card] = yield* waitReal(
      "the MCP server card",
      store.listRequests(threadId).pipe(Effect.map((all) => all.length === 1 && all)),
    );
    return card as ApprovalRequest;
  });

const answer = (threadId: ThreadId, card: ApprovalRequest, decision: "allow" | "deny") =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    yield* asLocalAppAnswerForTests(
      runtimes.respond(threadId, card.id, { kind: "approval", decision, scope: "once" }),
    );
  });

const noCard = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* settle;
    expect(yield* store.listRequests(threadId)).toEqual([]);
  });

const plainThread = (world: World) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const thread = yield* runtimes.create({
      projectRoot: world.repo,
      checkout: { kind: "main", path: world.repo },
      title: "The user's own thread",
    });
    yield* waitStatus(thread.id, "idle");
    return thread;
  });

const LOCAL = {
  name: "docs-index",
  server: {
    type: "stdio",
    command: "npx",
    args: ["-y", "@example/docs-index-mcp", "--root", "/work/docs"],
    env: { LOG_LEVEL: "info" },
  },
  targets: ["claude", "codex"],
  reason: "You asked for search over the local docs.",
} as const;

const REMOTE = {
  name: "tracker",
  server: { type: "http", url: "https://mcp.example.invalid/tracker" },
  targets: ["claude"],
  reason: "You asked to read the tracker from threads.",
} as const;

const decodeCard = Schema.decodeUnknownSync(McpServerProposalCard);

describe("mcp_server_propose", () => {
  it.effect("isn't offered where a platform runs the server", () =>
    inMcp(
      () =>
        Effect.gen(function* () {
          const names = (yield* AppToolRegistry).definitions.map((d) => d.descriptor.name);
          expect(names).not.toContain(TOOL);
        }),
      { embedding: true, headless: true },
    ),
  );

  it.effect("is bound for orchestrators, workers and plain threads, never memory updates", () =>
    inMcp(() =>
      Effect.gen(function* () {
        const registry = yield* AppToolRegistry;
        const bound = (audience: ToolAudience) =>
          registry
            .forTransport("t" as ThreadId, audience)
            .some((tool) => tool.descriptor.name === TOOL);
        expect([bound("orchestrator"), bound("worker"), bound("plain"), bound("dream")]).toEqual([
          true,
          true,
          true,
          false,
        ]);
      }),
    ),
  );

  it.effect("is approved only in the local app: a paired browser's approval is refused", () =>
    inMcp((world, cli) =>
      Effect.gen(function* () {
        const fake = yield* FakeAgentControl;
        const store = yield* ThreadStore;
        // The socket's own handlers, as a paired browser and the local app reach them.
        const socket = makeRespondHandlers(store, yield* ThreadRuntimes);
        const thread = yield* plainThread(world);
        const asked = yield* call(thread.id, "plain", LOCAL).pipe(Effect.forkScoped);
        const card = yield* cardIn(thread.id);
        const allow = {
          threadId: thread.id,
          requestId: card.id,
          answer: { kind: "approval", decision: "allow", scope: "once" },
          ...(card.shown === undefined ? {} : { shown: card.shown }),
        } as const;
        const paired = { headers: {} };
        const forged = { headers: { [LOCAL_APP_HEADER]: "forged" } };
        for (const from of [paired, forged, undefined]) {
          const outcome = yield* socket["thread.respond"](allow, from).pipe(
            Effect.as("approved" as const),
            Effect.catch((error) => Effect.succeed(error)),
          );
          expect(outcome).toMatchObject({ _tag: "InvalidState", message: APPROVE_IN_LOCAL_APP });
        }
        const [many] = yield* socket["thread.respondMany"]({ answers: [allow] }, paired);
        expect(many).toMatchObject({ ok: false, error: APPROVE_IN_LOCAL_APP });
        // The card is still up for the local app, and nothing was written.
        yield* settle;
        expect((yield* store.listRequests(thread.id)).map((each) => each.id)).toEqual([card.id]);
        expect(cli.calls).toEqual([]);
        expect(fake.mcpConfigCalls).toEqual([]);

        yield* socket["thread.respond"](allow, { headers: localAppHeadersForTests() });
        expect(yield* Fiber.join(asked)).toMatchObject({ applied: true, action: "add" });
        expect(fake.mcpConfigCalls).toEqual(["codex:add:user:docs-index"]);
      }),
    ),
  );

  it.effect("refuses a signed-in member's approval over HTTP and writes nothing", () =>
    inMcp((world, cli) =>
      Effect.gen(function* () {
        const fake = yield* FakeAgentControl;
        const store = yield* ThreadStore;
        const thread = yield* plainThread(world);
        yield* call(thread.id, "plain", LOCAL).pipe(Effect.forkScoped);
        const card = yield* cardIn(thread.id);
        expect(yield* answerAsMemberForTests(thread.id, card, "allow")).toEqual({
          status: 409,
          body: { _tag: "InvalidState", message: DEPLOYMENT_APPROVAL },
        });
        yield* settle;
        expect((yield* store.listRequests(thread.id)).map((each) => each.id)).toEqual([card.id]);
        expect(cli.calls).toEqual([]);
        expect(fake.mcpConfigCalls).toEqual([]);
      }),
    ),
  );

  it.effect("lets a paired browser decline", () =>
    inMcp((world, cli) =>
      Effect.gen(function* () {
        const socket = makeRespondHandlers(yield* ThreadStore, yield* ThreadRuntimes);
        const thread = yield* plainThread(world);
        const asked = yield* call(thread.id, "plain", LOCAL).pipe(Effect.flip, Effect.forkScoped);
        const card = yield* cardIn(thread.id);
        yield* socket["thread.respond"](
          {
            threadId: thread.id,
            requestId: card.id,
            answer: { kind: "approval", decision: "deny", scope: "once" },
            ...(card.shown === undefined ? {} : { shown: card.shown }),
          },
          { headers: {} },
        );
        expect(yield* Fiber.join(asked)).toMatchObject({ approvalRequired: true });
        expect(cli.calls).toEqual([]);
      }),
    ),
  );

  it.effect("writes nothing when the user declines", () =>
    inMcp((world, cli) =>
      Effect.gen(function* () {
        const fake = yield* FakeAgentControl;
        const thread = yield* plainThread(world);
        const asked = yield* call(thread.id, "plain", LOCAL).pipe(Effect.flip, Effect.forkScoped);
        const card = yield* cardIn(thread.id);
        expect(card.scopes).toEqual(["once"]);
        expect(card.suggestions).toEqual([]);
        yield* answer(thread.id, card, "deny");
        const error = yield* Fiber.join(asked);
        expect(error).toBeInstanceOf(AppToolError);
        expect(error.message).toBe("The user declined the MCP server change; nothing changed.");
        expect(cli.calls).toEqual([]);
        expect(fake.mcpConfigCalls).toEqual([]);
      }),
    ),
  );

  it.effect("shows a local server whole, and on approval adds it through each CLI", () =>
    inMcp((world, cli) =>
      Effect.gen(function* () {
        const fake = yield* FakeAgentControl;
        const thread = yield* plainThread(world);
        const asked = yield* call(thread.id, "plain", LOCAL).pipe(Effect.forkScoped);
        const request = yield* cardIn(thread.id);
        const card = decodeCard(request.input);
        expect(card).toMatchObject({
          name: "docs-index",
          action: "add",
          transport: "stdio",
          commandLine: "npx -y @example/docs-index-mcp --root /work/docs",
          env: [{ name: "LOG_LEVEL", value: "info" }],
          scope: "user",
        });
        expect(card.targets.map((t) => t.label)).toEqual(["Claude Code", "Codex"]);
        // The card names what the user is agreeing to: the server, that it runs here, and where.
        for (const part of ["docs-index", "this machine", "Claude Code", "Codex"])
          expect(request.description).toContain(part);
        // Nothing is written while the card waits.
        expect(cli.calls).toEqual([]);
        yield* answer(thread.id, request, "allow");
        expect(yield* Fiber.join(asked)).toMatchObject({ applied: true, action: "add" });
        expect(cli.calls).toEqual([
          [
            "mcp",
            "add-json",
            "--scope",
            "user",
            "docs-index",
            JSON.stringify({
              type: "stdio",
              command: "npx",
              args: ["-y", "@example/docs-index-mcp", "--root", "/work/docs"],
              env: { LOG_LEVEL: "info" },
            }),
          ],
        ]);
        expect(fake.mcpConfigCalls).toEqual(["codex:add:user:docs-index"]);
      }),
    ),
  );

  it.effect("writes a project server to the caller's checkout, with sign-in steps", () =>
    inMcp((world, cli) =>
      Effect.gen(function* () {
        const thread = yield* plainThread(world);
        const asked = yield* call(thread.id, "plain", { ...REMOTE, scope: "project" }).pipe(
          Effect.forkScoped,
        );
        const request = yield* cardIn(thread.id);
        const card = decodeCard(request.input);
        expect(card).toMatchObject({
          transport: "http",
          url: "https://mcp.example.invalid/tracker",
          host: "mcp.example.invalid",
          scope: "project",
        });
        expect(card.targets[0]?.where).toContain(`${world.repo}/.mcp.json`);
        expect(card.notes?.[0]).toContain("/mcp and choose Authenticate");
        yield* answer(thread.id, request, "allow");
        const result = (yield* Fiber.join(asked)) as { readonly notes: ReadonlyArray<string> };
        expect(result.notes[0]).toContain("/mcp");
        expect(cli.calls).toEqual([
          [
            "mcp",
            "add-json",
            "--scope",
            "project",
            "tracker",
            JSON.stringify({ type: "http", url: "https://mcp.example.invalid/tracker" }),
          ],
        ]);
      }),
    ),
  );

  it.effect("refuses a taken name unless asked to replace it, then shows and replaces both", () =>
    inMcp((world, cli) =>
      Effect.gen(function* () {
        const fake = yield* FakeAgentControl;
        cli.configured.push({
          name: "docs-index",
          transport: "http",
          url: "https://old.example.invalid/mcp",
          scope: "user",
          carriesValues: true,
        });
        const thread = yield* plainThread(world);
        const refused = yield* call(thread.id, "plain", LOCAL).pipe(Effect.flip);
        expect(refused.message).toContain("Claude Code already has an MCP server named docs-index");
        expect(refused.message).toContain("replace: true");
        yield* noCard(thread.id);

        const asked = yield* call(thread.id, "plain", { ...LOCAL, replace: true }).pipe(
          Effect.forkScoped,
        );
        const request = yield* cardIn(thread.id);
        const card = decodeCard(request.input);
        expect(card.action).toBe("replace");
        expect(card.targets[0]?.replaces).toEqual({
          transport: "http",
          scope: "user",
          url: "https://old.example.invalid/mcp",
          carriesValues: true,
        });
        expect(card.targets[1]?.replaces).toBeUndefined();
        yield* answer(thread.id, request, "allow");
        expect(yield* Fiber.join(asked)).toMatchObject({ applied: true, action: "replace" });
        // Claude Code's add refuses a taken name, so the old one goes first.
        expect(cli.calls.map((args) => args.slice(0, 5))).toEqual([
          ["mcp", "remove", "--scope", "user", "docs-index"],
          ["mcp", "add-json", "--scope", "user", "docs-index"],
        ]);
        expect(fake.mcpConfigCalls).toEqual(["codex:add:user:docs-index"]);
      }),
    ),
  );

  it.effect("writes nothing when a server of the name appears while the card waits", () =>
    inMcp((world, cli) =>
      Effect.gen(function* () {
        const thread = yield* plainThread(world);
        const asked = yield* call(thread.id, "plain", LOCAL).pipe(Effect.flip, Effect.forkScoped);
        const request = yield* cardIn(thread.id);
        cli.configured.push({
          name: "docs-index",
          transport: "stdio",
          command: "other",
          scope: "user",
          carriesValues: false,
        });
        yield* answer(thread.id, request, "allow");
        const error = yield* Fiber.join(asked);
        expect(error.message).toContain(
          "Claude Code's docs-index changed after the card was drawn",
        );
        expect(cli.calls).toEqual([]);
      }),
    ),
  );

  it.effect("never overwrites a server that appears between one target's write and the next", () =>
    inMcp((world, cli) =>
      Effect.gen(function* () {
        const fake = yield* FakeAgentControl;
        const codex = (yield* (yield* AgentHosts).get("codex")).mcpConfig!;
        // While Claude Code's add runs, Codex gets a server of the name by another way than Gram's
        // writes (its own CLI, a hand edit), which no lock of Gram's holds back.
        cli.during.run = (args) =>
          args[1] === "add-json"
            ? codex
                .add(
                  { cwd: world.repo, scope: "user", name: "docs-index" },
                  { type: "http", url: "https://other.example.invalid/mcp" },
                )
                .pipe(Effect.orDie)
            : Effect.void;
        const thread = yield* plainThread(world);
        const asked = yield* call(thread.id, "plain", LOCAL).pipe(Effect.flip, Effect.forkScoped);
        const request = yield* cardIn(thread.id);
        expect(decodeCard(request.input).action).toBe("add");
        yield* answer(thread.id, request, "allow");
        const error = yield* Fiber.join(asked);
        expect(error.message).toContain("Codex's docs-index changed after the card was drawn");
        expect(error.message).toContain(
          "nothing was written to Codex. Claude Code already has it.",
        );
        // Only the other writer's add reached Codex; the proposal's never did.
        expect(fake.mcpConfigCalls).toEqual(["codex:add:user:docs-index"]);
        const [held] = yield* codex.list({ cwd: world.repo, checkSignIn: false });
        expect(held?.url).toBe("https://other.example.invalid/mcp");
      }),
    ),
  );

  it.effect("holds Settings' own add of the name until an approved proposal has written", () =>
    inMcp((world, cli) =>
      Effect.gen(function* () {
        const fake = yield* FakeAgentControl;
        const { handlers } = yield* ConnectorConfigs;
        const release = yield* Deferred.make<void>();
        const started = yield* Deferred.make<void>();
        cli.during.run = (args) =>
          args[1] === "add-json"
            ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release)))
            : Effect.void;
        const thread = yield* plainThread(world);
        const asked = yield* call(thread.id, "plain", LOCAL).pipe(Effect.forkScoped);
        yield* answer(thread.id, yield* cardIn(thread.id), "allow");
        // The proposal holds the name's lock, in the middle of Claude Code's add.
        yield* Deferred.await(started);
        const settings = yield* handlers["connectors.add"]({
          cwd: world.repo,
          scope: "user",
          name: "docs-index",
          config: { type: "http", url: "https://settings.example.invalid/mcp" },
          targets: ["codex"],
        }).pipe(Effect.forkScoped);
        yield* settle;
        expect(fake.mcpConfigCalls).toEqual([]);
        yield* Deferred.succeed(release, undefined);
        expect(yield* Fiber.join(asked)).toMatchObject({ applied: true, action: "add" });
        yield* Fiber.join(settings);
        // The proposal wrote Codex as its card showed, then the user's own add ran after it.
        expect(fake.mcpConfigCalls).toEqual([
          "codex:add:user:docs-index",
          "codex:add:user:docs-index",
        ]);
      }),
    ),
  );

  it.effect("withdraws the card when it expires and writes nothing", () =>
    inMcp((world, cli) =>
      Effect.gen(function* () {
        const thread = yield* plainThread(world);
        const asked = yield* call(thread.id, "plain", REMOTE).pipe(Effect.flip, Effect.forkScoped);
        yield* cardIn(thread.id);
        yield* TestClock.adjust("16 minutes");
        const error = yield* Fiber.join(asked);
        expect(error.message).toContain("The MCP server proposal expired");
        yield* noCard(thread.id);
        expect(cli.calls).toEqual([]);
      }),
    ),
  );

  it.effect("refuses credentials and Gram's own name before any card", () =>
    inMcp((world, cli) =>
      Effect.gen(function* () {
        const thread = yield* plainThread(world);
        for (const [input, said] of [
          [{ ...REMOTE, name: "gram" }, "Gram's own server"],
          [
            { ...REMOTE, server: { ...REMOTE.server, headers: { Authorization: "Bearer abc" } } },
            "Header Authorization looks like a credential",
          ],
          [
            { ...LOCAL, server: { ...LOCAL.server, env: { SERVICE_TOKEN: "x" } } },
            "Env var SERVICE_TOKEN looks like a credential",
          ],
          [{ ...LOCAL, targets: ["codex"], scope: "project" }, "Codex keeps MCP servers"],
        ] as const) {
          const refused = yield* call(thread.id, "plain", input).pipe(Effect.flip);
          expect(refused.message).toContain("Nothing was proposed.");
          expect(refused.message).toContain(said);
        }
        yield* noCard(thread.id);
        expect(cli.calls).toEqual([]);
      }),
    ),
  );

  it.effect("lets a worker propose, on a card in its own thread", () =>
    inMcp((world, cli) =>
      Effect.gen(function* () {
        const { session } = yield* openOrchestrator(world);
        const { thread: worker } = yield* spawn(session, { feature: "docs" });
        const asked = yield* call(worker.id, "worker", REMOTE).pipe(Effect.forkScoped);
        const request = yield* cardIn(worker.id);
        yield* answer(worker.id, request, "allow");
        expect(yield* Fiber.join(asked)).toMatchObject({ applied: true });
        expect(cli.calls).toHaveLength(1);
      }),
    ),
  );
});
