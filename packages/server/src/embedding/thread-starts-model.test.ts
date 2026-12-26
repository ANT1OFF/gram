import { afterAll, expect, layer } from "@effect/vitest";
import { AgentUnavailable, type AgentModel, type ThreadId } from "@gram/contracts";
import { captureLogs } from "@gram/agents/testing/logs";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { renameSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { ServerConfig } from "../config.ts";
import { gitPlatformTest } from "../git/platform.ts";
import { eventually, makeRepo, removeDir, run, tempDir } from "../git/test-repo.ts";
import { HttpServer } from "../platform/unstable.ts";
import { ServerLayer, serverPort } from "../http/server.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { AgentHosts } from "../runtime/agent-hosts.ts";
import { FakeAgentAdapter, FakeAgentControl } from "../runtime/fake-agent.ts";
import { TurnHooks } from "../runtime/hooks.ts";
import { TEST_CONFIG } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";

const TOKEN = "embed-model-alias-token-0123456789abcdef";

const tmp = tempDir();
afterAll(() => removeDir(tmp));

const row = (id: string, displayName: string, resolvedId?: string): AgentModel => ({
  id,
  displayName,
  supportsEffort: true,
  efforts: ["low", "medium", "high"],
  ...(resolvedId === undefined ? {} : { resolvedId }),
});

const call = (port: number, path: string, body: unknown) =>
  Effect.promise(
    () =>
      new Promise<{ readonly status: number; readonly body: string }>((resolve, reject) => {
        const req = httpRequest(
          {
            host: "127.0.0.1",
            port,
            path,
            method: "POST",
            agent: false,
            headers: {
              host: "gram.workspace.svc.cluster.local:8080",
              authorization: `Bearer ${TOKEN}`,
              "content-type": "application/json",
            },
          },
          (res) => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => (text += chunk));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
          },
        );
        req.on("error", reject);
        req.end(JSON.stringify(body));
      }),
  );

const port = Effect.map(HttpServer.HttpServer, serverPort);

const clones = join(tmp, "clones");
const repo = join(clones, "api");
makeRepo(join(clones, "api-tmp"));
renameSync(join(clones, "api-tmp", "repo"), repo);
run(repo, "remote", "add", "origin", "https://github.com/acme/api");

let listed: ReadonlyArray<AgentModel> = [
  row("claude-opus-5-5", "Opus 5.5"),
  row("claude-opus-5-6", "Opus 5.6"),
  row("claude-sonnet-5-6", "Sonnet 5.6"),
];
let listError: string | undefined;

const fakeWithOverride = Layer.effect(
  AgentHosts,
  Effect.gen(function* () {
    const base = yield* AgentHosts;
    return AgentHosts.of({
      ...base,
      get: (agent) =>
        base.get(agent).pipe(
          Effect.map((host) =>
            agent === "claude"
              ? {
                  ...host,
                  listModels: () =>
                    listError === undefined
                      ? Effect.succeed([...listed])
                      : Effect.fail(new AgentUnavailable({ agent: "claude", message: listError })),
                }
              : host,
          ),
        ),
    });
  }),
).pipe(Layer.provideMerge(FakeAgentAdapter));

const testLayer = ServerLayer.pipe(
  Layer.provideMerge(fakeWithOverride),
  Layer.provide(TurnHooks.layerNoop),
  Layer.provide(gitPlatformTest()),
  Layer.provide(
    ServerConfig.layer({
      ...TEST_CONFIG,
      embedding: true,
      embed: { inboundToken: TOKEN, repoEvents: "poll" },
      dataDir: join(tmp, "data"),
    }),
  ),
  Layer.orDie,
  Layer.provideMerge(captureLogs({ printWarnings: true }).layer),
);

layer(testLayer, { excludeTestServices: true })(
  "embedded thread-starts with a pinned-only Claude list",
  (it) => {
    it.effect(
      "pins a fresh start to the newest offered id, keeps it on resume, moves the next start when a newer model appears, and leaves saved preferences as the alias",
      () =>
        Effect.gen(function* () {
          const at = yield* port;
          const store = yield* ThreadStore;
          const runtimes = yield* ThreadRuntimes;
          const control = yield* FakeAgentControl;
          const person = { id: "user-1", name: "Ada" };

          // Save the user's default choice as the family alias `opus`, plus our local clone root.
          yield* store.updateSettings(
            (settings) => ({
              ...settings,
              agents: {
                ...settings.agents,
                cloneFolder: clones,
                defaultModel: { agent: "claude", model: "opus", variant: "high" },
              },
            }),
            [
              ["agents", "cloneFolder"],
              ["agents", "defaultModel"],
            ],
          );

          // Fresh start #1: caller passes the family alias in the existing `model` field.
          const start1 = yield* call(at, "/embed/v1/thread-starts", {
            person,
            key: "fresh-1",
            repositories: ["acme/api"],
            model: { agent: "claude", model: "opus", variant: "high" },
            text: "First task",
          });
          expect(start1.status).toBe(200);
          const id1 = (JSON.parse(start1.body) as { threadId: ThreadId }).threadId;
          const thread1 = yield* store.getThread(id1);
          expect(thread1.model).toEqual({
            agent: "claude",
            model: "claude-opus-5-6",
            variant: "high",
          });

          const session1 = yield* eventually(
            "first session opened",
            Effect.sync(() =>
              control.sessions.find(
                (s) =>
                  s.options.threadId === id1 && s.sent.some((input) => input.text === "First task"),
              ),
            ),
          );
          expect(session1.options.model?.model).toBe("claude-opus-5-6");
          yield* session1.completeTurn();

          // Saved preference stays `opus`, never overwritten by the exact session pin.
          expect((yield* store.getSettings).agents.defaultModel).toEqual({
            agent: "claude",
            model: "opus",
            variant: "high",
          });

          // A newer Opus appears in the deployment's pinned-only list between two sessions.
          listed = [...listed, row("claude-opus-5-7", "Opus 5.7")];

          // Resume session #1 after eviction: keeps its exact pinned id (`claude-opus-5-6`).
          yield* eventually(
            "first session rested",
            runtimes.restSession(id1).pipe(Effect.map((r) => (r === "rested" ? r : undefined))),
          );
          yield* runtimes.send(id1, { text: "Follow up on first task" });
          const resumed1 = yield* eventually(
            "first session resumed",
            Effect.sync(() =>
              control.sessions.find(
                (s) =>
                  s !== session1 &&
                  s.options.threadId === id1 &&
                  s.sent.some((input) => input.text === "Follow up on first task"),
              ),
            ),
          );
          expect(resumed1.options.model?.model).toBe("claude-opus-5-6");
          expect(resumed1.options.resumeId).toBeDefined();
          yield* resumed1.completeTurn();

          // `thread-start-model` and fresh start #2 (using saved `opus` default) resolve to 5.7.
          const preview = yield* call(at, "/embed/v1/thread-start-model", { person });
          expect(preview.status).toBe(200);
          expect(JSON.parse(preview.body)).toEqual({
            model: { agent: "claude", model: "claude-opus-5-7" },
            mode: "auto",
          });

          const start2 = yield* call(at, "/embed/v1/thread-starts", {
            person,
            key: "fresh-2",
            repositories: ["acme/api"],
            text: "Second task",
          });
          expect(start2.status).toBe(200);
          const id2 = (JSON.parse(start2.body) as { threadId: ThreadId }).threadId;
          const thread2 = yield* store.getThread(id2);
          expect(thread2.model).toEqual({
            agent: "claude",
            model: "claude-opus-5-7",
            variant: "high",
          });
          const session2 = yield* eventually(
            "second session opened",
            Effect.sync(() =>
              control.sessions.find(
                (s) =>
                  s.options.threadId === id2 &&
                  s.sent.some((input) => input.text === "Second task"),
              ),
            ),
          );
          expect(session2.options.model?.model).toBe("claude-opus-5-7");
          yield* session2.completeTurn();

          // Saved preference still stays `opus`.
          expect((yield* store.getSettings).agents.defaultModel).toEqual({
            agent: "claude",
            model: "opus",
            variant: "high",
          });

          // Older embedder passing an exact pinned id keeps that exact id.
          const pinnedStart = yield* call(at, "/embed/v1/thread-starts", {
            person,
            key: "older-pin",
            repositories: ["acme/api"],
            model: { agent: "claude", model: "claude-opus-5-5" },
            text: "Pinned task",
          });
          expect(pinnedStart.status).toBe(200);
          const pinnedId = (JSON.parse(pinnedStart.body) as { threadId: ThreadId }).threadId;
          expect((yield* store.getThread(pinnedId)).model.model).toBe("claude-opus-5-5");

          // None offered for the family: refused, naming the family.
          listed = [row("claude-sonnet-5-6", "Sonnet 5.6")];
          const refused = yield* call(at, "/embed/v1/thread-starts", {
            person,
            key: "no-opus",
            repositories: ["acme/api"],
            model: { agent: "claude", model: "opus" },
            text: "Should refuse",
          });
          expect(refused.status).toBe(409);
          expect(refused.body).toContain("opus");

          // In an embedded/hosted session, even when the agent lists the alias itself, the agent
          // always receives the exact pinned id reported by the row (never `opus`).
          listed = [row("opus", "Opus 5.7", "claude-opus-5-7")];
          const aliasPreview = yield* call(at, "/embed/v1/thread-start-model", { person });
          expect(aliasPreview.status).toBe(200);
          expect(JSON.parse(aliasPreview.body)).toEqual({
            model: { agent: "claude", model: "claude-opus-5-7" },
            mode: "auto",
          });
          const aliasStart = yield* call(at, "/embed/v1/thread-starts", {
            person,
            key: "alias-listed",
            repositories: ["acme/api"],
            model: { agent: "claude", model: "opus" },
            text: "Alias task",
          });
          expect(aliasStart.status).toBe(200);
          const aliasId = (JSON.parse(aliasStart.body) as { threadId: ThreadId }).threadId;
          expect((yield* store.getThread(aliasId)).model.model).toBe("claude-opus-5-7");
          const aliasSession = yield* eventually(
            "alias session opened with exact id",
            Effect.sync(() =>
              control.sessions.find(
                (s) =>
                  s.options.threadId === aliasId &&
                  s.sent.some((input) => input.text === "Alias task"),
              ),
            ),
          );
          expect(aliasSession.options.model?.model).toBe("claude-opus-5-7");
          yield* aliasSession.completeTurn();

          // `[1m]` family names also resolve to the newest matching `[1m]` exact id.
          listed = [
            row("claude-opus-5-7", "Opus 5.7"),
            row("claude-opus-5-7[1m]", "Opus 5.7 (1M context)"),
          ];
          const longStart = yield* call(at, "/embed/v1/thread-starts", {
            person,
            key: "long-family",
            repositories: ["acme/api"],
            model: { agent: "claude", model: "opus[1m]" },
            text: "Long context task",
          });
          expect(longStart.status).toBe(200);
          const longId = (JSON.parse(longStart.body) as { threadId: ThreadId }).threadId;
          expect((yield* store.getThread(longId)).model.model).toBe("claude-opus-5-7[1m]");

          // Empty list: refused with a retryable message instead of passing `opus` through.
          listed = [];
          const emptyPreview = yield* call(at, "/embed/v1/thread-start-model", { person });
          expect(emptyPreview.status).toBe(409);
          expect(emptyPreview.body).toMatch(/empty/i);
          const emptyStart = yield* call(at, "/embed/v1/thread-starts", {
            person,
            key: "empty-list",
            repositories: ["acme/api"],
            model: { agent: "claude", model: "opus" },
            text: "Should refuse on empty list",
          });
          expect(emptyStart.status).toBe(409);
          expect(emptyStart.body).toMatch(/empty/i);

          // Unreadable list: refused with a retryable message instead of passing `opus` through.
          listError = "Claude CLI unavailable";
          const unreadablePreview = yield* call(at, "/embed/v1/thread-start-model", { person });
          expect(unreadablePreview.status).toBe(409);
          expect(unreadablePreview.body).toMatch(/couldn't be read/i);
          const unreadableStart = yield* call(at, "/embed/v1/thread-starts", {
            person,
            key: "unreadable-list",
            repositories: ["acme/api"],
            model: { agent: "claude", model: "opus" },
            text: "Should refuse on unreadable list",
          });
          expect(unreadableStart.status).toBe(409);
          expect(unreadableStart.body).toMatch(/couldn't be read/i);
          listError = undefined;

          // `setModel` on a running hosted thread resolves a family alias to the exact id before
          // saving and telling the agent, refuses when unresolvable (keeping the current model),
          // and resuming a thread saved on a family alias also resolves to the exact id.
          listed = [
            row("opus", "Opus 5.6", "claude-opus-5-6"),
            row("sonnet", "Sonnet 5.6", "claude-sonnet-5-6"),
          ];
          const switchStart = yield* call(at, "/embed/v1/thread-starts", {
            person,
            key: "switch-hosted",
            repositories: ["acme/api"],
            model: { agent: "claude", model: "claude-sonnet-5-6" },
            text: "Start on Sonnet",
          });
          expect(switchStart.status).toBe(200);
          const switchId = (JSON.parse(switchStart.body) as { threadId: ThreadId }).threadId;
          const switchSession = yield* eventually(
            "switch session opened",
            Effect.sync(() =>
              control.sessions.find(
                (s) =>
                  s.options.threadId === switchId &&
                  s.sent.some((input) => input.text === "Start on Sonnet"),
              ),
            ),
          );
          yield* switchSession.completeTurn();

          yield* runtimes.setModel(switchId, { agent: "claude", model: "opus" });
          expect((yield* store.getThread(switchId)).model.model).toBe("claude-opus-5-6");
          expect(switchSession.models.at(-1)?.model).toBe("claude-opus-5-6");

          // Unresolvable lists (empty / unreadable) refuse `setModel` and keep the current model.
          listed = [];
          const emptySwitch = yield* runtimes
            .setModel(switchId, { agent: "claude", model: "sonnet" })
            .pipe(Effect.flip);
          expect(emptySwitch.message).toMatch(/empty/i);
          expect((yield* store.getThread(switchId)).model.model).toBe("claude-opus-5-6");

          listError = "Claude CLI unavailable";
          const unreadableSwitch = yield* runtimes
            .setModel(switchId, { agent: "claude", model: "sonnet" })
            .pipe(Effect.flip);
          expect(unreadableSwitch.message).toMatch(/couldn't be read/i);
          expect((yield* store.getThread(switchId)).model.model).toBe("claude-opus-5-6");
          listError = undefined;

          // Restart/resume keeps the exact pinned id; a legacy hosted thread saved as `opus`
          // also resolves to the exact id on resume.
          listed = [
            row("opus", "Opus 5.6", "claude-opus-5-6"),
            row("sonnet", "Sonnet 5.6", "claude-sonnet-5-6"),
          ];
          yield* eventually(
            "switch session rested",
            runtimes
              .restSession(switchId)
              .pipe(Effect.map((r) => (r === "rested" ? r : undefined))),
          );
          yield* store.updateThread(switchId, (t) => ({
            ...t,
            model: { agent: "claude", model: "opus" },
          }));
          yield* runtimes.send(switchId, { text: "Resume hosted thread" });
          const resumedSwitch = yield* eventually(
            "switch session resumed",
            Effect.sync(() =>
              control.sessions.find(
                (s) =>
                  s !== switchSession &&
                  s.options.threadId === switchId &&
                  s.sent.some((input) => input.text === "Resume hosted thread"),
              ),
            ),
          );
          expect(resumedSwitch.options.model?.model).toBe("claude-opus-5-6");
          expect((yield* store.getThread(switchId)).model.model).toBe("claude-opus-5-6");
          yield* resumedSwitch.completeTurn();
        }),
    );
  },
);
