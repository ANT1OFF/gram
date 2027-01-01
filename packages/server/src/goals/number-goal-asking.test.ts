// A Codex thread's goal calls as they arrive: over HTTP, with the client able to give up on one.

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { describe, expect, it } from "@effect/vitest";
import { type PendingRequest, RequestNotFound, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { CodexCallLimit } from "../app-tools/call-limit.ts";
import { type AppToolDefinition, defineAppTool } from "../app-tools/definition.ts";
import { McpRoute } from "../app-tools/http-mcp.ts";
import { mcpConnectionFor, McpTokens } from "../app-tools/mcp-tokens.ts";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { hasGit } from "../git/test-repo.ts";
import { makeWorld, serverLayer, waitReal, type World } from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { HttpRouter } from "../platform/unstable.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { makeNumberGoalTools } from "./number-goal-tools.ts";

const LIMIT_MS = 600;

const GOAL = {
  title: "Lint errors",
  command: "echo ran >> runs.txt; echo 9",
  reads: "output",
  direction: "atMost",
  target: 2,
};

interface Answered {
  readonly isError?: boolean;
  readonly content: ReadonlyArray<{ readonly text: string }>;
}

const hangs = (name: string, handle: AppToolDefinition["handle"]) =>
  defineAppTool({
    descriptor: { name, class: "self", description: "Never answers." },
    input: Schema.Struct({ x: Schema.optionalKey(Schema.String) }),
    handle,
  });

const opened = (world: World) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const registry = yield* AppToolRegistry;
    yield* registry.register([
      ...(yield* makeNumberGoalTools),
      hangs("hang", () => Effect.never),
      hangs("hang_hard", () => Effect.uninterruptible(Effect.sleep("4 seconds"))),
    ]);
    const { id } = yield* runtimes.create({
      model: { agent: "codex", model: "fake-codex" },
      projectRoot: world.repo,
      checkout: { kind: "main", path: world.repo },
      mode: "auto",
      input: { text: "Get lint errors to 2" },
    });
    yield* waitReal(
      "the turn",
      runtimes.status(id).pipe(Effect.map((status) => status === "running")),
    );
    const connection = yield* mcpConnectionFor(id);
    let calls = 0;
    const call = (name: string, input: unknown) =>
      Effect.promise(async (signal) => {
        const response = await fetch(connection.url, {
          method: "POST",
          signal,
          headers: {
            ...connection.headers,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: ++calls,
            method: "tools/call",
            params: { name, arguments: input },
          }),
        });
        const { result } = (await response.json()) as { readonly result: Answered };
        return { failed: result.isError === true, text: result.content[0]?.text ?? "" };
      });
    const card = waitReal("the card", store.listRequests(id).pipe(Effect.map(([first]) => first)));
    const answer = (to: PendingRequest, decision: "allow" | "deny") =>
      runtimes.respond(id, to.id, { kind: "approval", decision, scope: "once" }, to.shown);
    const ran = () => {
      const file = join(world.repo, "runs.txt");
      return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").length : 0;
    };
    return { id, call, card, answer, ran };
  });

const overHttp = <A, E>(
  body: (
    world: World,
  ) => Effect.Effect<A, E, Effect.Services<ReturnType<typeof opened>> | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const transport = Layer.mergeAll(
      McpTokens.layer,
      NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 }),
    );
    const server = HttpRouter.serve(McpRoute, { disableListenLog: true, disableLogger: true }).pipe(
      Layer.provideMerge(serverLayer(world).pipe(Layer.provideMerge(transport))),
      Layer.provide(Layer.succeed(CodexCallLimit)(LIMIT_MS)),
    );
    return yield* body(world).pipe(Effect.provide(server));
  }).pipe(Effect.scoped);

const openCards = (id: ThreadId) =>
  Effect.gen(function* () {
    return yield* (yield* ThreadStore).listRequests(id);
  });

describe.skipIf(!hasGit || process.platform === "win32")("a goal a Codex thread asks for", () => {
  it.live("runs once for a yes that comes after the limit on a call that asks nobody", () =>
    overHttp((world) =>
      Effect.gen(function* () {
        const { id, call, card, answer, ran } = yield* opened(world);
        const setting = yield* Effect.forkScoped(call("set_number_goal", GOAL));
        const asked = yield* card;
        yield* Effect.sleep(LIMIT_MS * 3);
        expect(setting.pollUnsafe()).toBeUndefined();
        const early = yield* call("measure_goal", { change: "x" });
        expect(early).toMatchObject({ failed: true });
        expect(early.text).toContain("still waits for the user's yes");
        expect(early.text).not.toContain("has no goal");
        expect(ran()).toBe(0);
        yield* answer(asked, "allow");
        const set = yield* Fiber.join(setting);
        expect(set.failed).toBe(false);
        expect(JSON.parse(set.text)).toMatchObject({ now: "9", stand: "open" });
        expect(ran()).toBe(1);
        expect(yield* openCards(id)).toEqual([]);
      }),
    ),
  );

  it.live("takes its card down with a call that ends unanswered, and a late yes runs nothing", () =>
    overHttp((world) =>
      Effect.gen(function* () {
        const { id, call, card, answer, ran } = yield* opened(world);
        const setting = yield* Effect.forkScoped(call("set_number_goal", GOAL));
        const asked = yield* card;
        yield* Fiber.interrupt(setting);
        yield* waitReal(
          "the card gone",
          openCards(id).pipe(Effect.map((cards) => cards.length === 0)),
        );
        expect(yield* Effect.flip(answer(asked, "allow"))).toBeInstanceOf(RequestNotFound);
        const after = yield* call("measure_goal", { change: "x" });
        expect(after.text).toContain('"Lint errors" still needs the user\'s yes');
        expect(after.text).not.toContain("has no goal");
        expect(ran()).toBe(0);

        const again = yield* Effect.forkScoped(call("set_number_goal", GOAL));
        yield* answer(yield* card, "deny");
        expect((yield* Fiber.join(again)).text).toContain("declined");
        expect((yield* call("measure_goal", { change: "x" })).text).toContain("has no goal");
        expect(ran()).toBe(0);
      }),
    ),
  );

  it.live("still ends a call that hangs and asks nobody", () =>
    overHttp((world) =>
      Effect.gen(function* () {
        const { call } = yield* opened(world);
        for (const name of ["hang", "hang_hard"]) {
          const ended = yield* call(name, {}).pipe(Effect.timeout("3 seconds"));
          expect(ended.failed).toBe(true);
          expect(ended.text).toContain(`ended ${name}`);
        }
      }),
    ),
  );

  it.live("says how long a change may be before an agent runs into it", () =>
    overHttp((world) =>
      Effect.gen(function* () {
        yield* opened(world);
        const { definitions } = yield* AppToolRegistry;
        const measure = definitions.find((each) => each.descriptor.name === "measure_goal");
        expect(measure?.descriptor.description).toContain("at most 80 characters");
      }),
    ),
  );
});
