import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_CHARTER, HostId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { afterAll, vi } from "vitest";
import { hasGit } from "../git/test-repo.ts";
import { memoryMachineStore } from "../host/paired-machines.ts";
import { type ListedMachine, RemoteHosts } from "../host/remote-hosts.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { Orchestration } from "./service.ts";
import { inServer } from "./service-kit.ts";
import { atAutonomy, makeWorld, openOrchestrator, serverLayer, spawn } from "./test-harness.ts";

vi.hoisted(() => vi.stubEnv("GRAM_ROLE_AGENTS", "antigravity"));
afterAll(() => vi.unstubAllEnvs());

const machine = {
  id: HostId.make("m-example"),
  name: "Example",
  platform: "linux",
  fingerprint: "synthetic",
  joinedAt: 1,
  confirmed: true,
  onlineSince: 2,
  via: "https://workers.example.test",
  onDemand: "worker",
  models: [{ id: "fake-opus", displayName: "Fake Opus", supportsEffort: false }],
  opencode: { found: true, models: [] },
  antigravity: {
    found: true,
    models: [
      {
        id: "gemini-fake-3",
        resolvedId: "gemini-fake-4",
        displayName: "Gemini",
        supportsEffort: false,
      },
    ],
  },
} satisfies ListedMachine;

const machines = (placed: ListedMachine) =>
  Layer.effect(
    RemoteHosts,
    RemoteHosts.make(memoryMachineStore()).pipe(
      Effect.map((hosts) => ({ ...hosts, list: () => [placed] })),
    ),
  );

const listed = { agent: "antigravity", model: "gemini-fake-3" } as const;
const missing = { agent: "antigravity", model: "gemini-fake-2" } as const;

describe.skipIf(!hasGit)("Antigravity orchestration workers", () => {
  it.effect("lists worker availability using the placed orchestrator's Antigravity catalog", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* Effect.gen(function* () {
        const store = yield* ThreadStore;
        const orchestration = yield* Orchestration;
        const { thread, workspaceId } = yield* openOrchestrator(world);
        yield* store.updateWorkspace(workspaceId, (state) => ({
          ...state,
          charter: { ...DEFAULT_CHARTER, autonomy: "full", workerModels: [listed, missing] },
        }));
        yield* store.updateThread(thread.id, (current) => ({
          ...current,
          currentCheckout: { ...current.checkout, hostId: machine.id },
        }));

        const result = yield* orchestration.listWorkers(thread.id, {});
        expect(result.workerModels).toHaveLength(2);
        expect(result.workerModels[0]).not.toHaveProperty("unavailable");
        expect(result.workerModels[1]).toMatchObject({
          unavailable: expect.stringContaining("Example's Antigravity doesn't list gemini-fake-2"),
        });
      }).pipe(Effect.provide(serverLayer(world).pipe(Layer.provide(machines(machine)))));
    }),
  );

  it.effect(
    "refuses a placed model pin when the machine's Antigravity resolves it to another model",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const placed = {
          ...machine,
          opencode: { found: true, models: machine.antigravity.models },
        };
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          const { thread, workspaceId } = yield* openOrchestrator(world);
          yield* store.updateWorkspace(workspaceId, (state) => ({
            ...state,
            charter: { ...DEFAULT_CHARTER, autonomy: "full", workerModels: [listed] },
          }));
          const orchestration = yield* Orchestration;
          const result = yield* orchestration
            .spawnWorker(thread.id, {
              project: "shop",
              feature: "placed-pin",
              title: "Check a model pin",
              brief: "Do the placed work.",
              machine: machine.name,
              model: "antigravity:gemini-fake-3",
            })
            .pipe(Effect.flip);
          expect(result.message).toContain(
            "Example runs antigravity:gemini-fake-3 as gemini-fake-4, not gemini-fake-3",
          );
        }).pipe(Effect.provide(serverLayer(world).pipe(Layer.provide(machines(placed)))));
      }),
  );

  it.effect("spawns an Antigravity worker without the user's browser even with Codex consent", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const { thread } = yield* openOrchestrator(world);
        yield* store.updateSettings((settings) => ({
          ...settings,
          workspaces: { workerBrowser: true },
          agents: { ...settings.agents, codexComputerUse: true },
        }));
        const session = yield* atAutonomy(thread, "full", { workerModels: [listed] });
        const worker = yield* spawn(session, { feature: "no-browser", browser: true });

        expect(worker.result).toMatchObject({
          warning: expect.stringContaining("Antigravity has no browser of yours"),
        });
        expect(worker.thread).not.toHaveProperty("browser");
        expect(worker.session.options.browser).toBe(false);
      }),
    ),
  );
});
