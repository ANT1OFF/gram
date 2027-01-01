import { describe, expect, it } from "@effect/vitest";
import {
  AgentUnavailable,
  applySettingsPatch,
  DEFAULT_CHARTER,
  DEFAULT_SETTINGS,
  HostId,
  RECOMMENDED,
  RECOMMENDED_ROSTER,
  type AgentKind,
  type AgentModel,
  type OrchestratorCharter,
  type ThreadId,
} from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { eventually, hasGit } from "../git/test-repo.ts";
import { RemoteHosts, type RemoteHostsShape } from "../host/remote-hosts.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { AgentHosts } from "../runtime/agent-hosts.ts";
import { FakeAgentAdapter, FakeAgentControl } from "../runtime/fake-agent.ts";
import { resolveSlot } from "../runtime/model-slots.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { orchestrationHandlers } from "./handler.ts";
import { subscriptionTaskCharter } from "./task-models.ts";
import { Orchestration } from "./service.ts";
import {
  makeWorld,
  openOrchestrator,
  openProject,
  outboxOf,
  serverLayer,
  spawn,
  waitSent,
} from "./test-harness.ts";
import { makeStopMarks } from "../host/stop-marks.ts";

const efforts = ["low", "medium", "high", "xhigh", "max"] as const;
const row = (id: string, resolvedId?: string): AgentModel => ({
  id,
  displayName: id,
  supportsEffort: true,
  efforts,
  ...(resolvedId === undefined ? {} : { resolvedId }),
});
/** Synthetic lists shaped like each CLI's: Claude's aliases, Codex's ids. */
const CLAUDE = [
  row("opus", "claude-opus-5-6"),
  row("sonnet", "claude-sonnet-5-6"),
  row("haiku", "claude-haiku-5-5"),
];
const CODEX = [row("gpt-6.1-sol"), row("gpt-6-luna")];

const listedBy = (lists: Partial<Record<AgentKind, AgentModel[]>>, agent: AgentKind) => () =>
  lists[agent] === undefined
    ? Effect.fail(new AgentUnavailable({ agent, message: "Synthetic signed-out CLI" }))
    : Effect.succeed(lists[agent]);

const adapters = (lists: Partial<Record<AgentKind, AgentModel[]>>) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const hosts = yield* AgentHosts;
      const fake = yield* FakeAgentControl;
      const claude = yield* hosts.get("claude");
      const codex = yield* hosts.get("codex");
      return Context.make(
        AgentHosts,
        AgentHosts.fromHosts([
          { ...claude, listModels: listedBy(lists, "claude") },
          // A prepared native home, so a Codex worker can ask under a gated autonomy.
          {
            ...codex,
            listModels: listedBy(lists, "codex"),
            nativeGateReady: Effect.succeed(true),
          },
        ]),
      ).pipe(Context.add(FakeAgentControl, fake));
    }),
  ).pipe(Layer.provide(FakeAgentAdapter), Layer.orDie);

const charter = (over: Partial<OrchestratorCharter>): OrchestratorCharter => ({
  maxConcurrentWorkers: 1,
  autonomy: "full",
  ...over,
});

describe.skipIf(!hasGit)("model slots that follow a tier", () => {
  it.effect("resolve on this machine, and a pinned slot stays as saved", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const context = yield* Layer.build(
          serverLayer(world, {}, adapters({ claude: CLAUDE, codex: CODEX })),
        );
        yield* Effect.gen(function* () {
          const hosts = yield* AgentHosts;
          expect(yield* resolveSlot(hosts, { tier: "scoped" })).toEqual({
            agent: "codex",
            model: "gpt-6.1-sol",
            variant: "medium",
            speed: "standard",
          });
          expect(yield* resolveSlot(hosts, { tier: "lead", agent: "codex" })).toMatchObject({
            model: "gpt-6.1-sol",
            variant: "high",
          });
          const pinned = { agent: "claude" as const, model: "opus", variant: "max" as const };
          expect(yield* resolveSlot(hosts, pinned)).toBe(pinned);
          // Nothing here fills Top: the caller's own fallback takes over.
          expect(yield* resolveSlot(hosts, { tier: "top" })).toBeUndefined();
        }).pipe(Effect.provide(context));
      }),
    ),
  );

  it.effect("open a Codex-only orchestrator on Sol at high, and resolve the roster", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const context = yield* Layer.build(serverLayer(world, {}, adapters({ codex: CODEX })));
        yield* Effect.gen(function* () {
          const orchestration = yield* Orchestration;
          const project = yield* openProject(world);
          const state = yield* orchestration.saveWorkspace({
            name: "Synthetic",
            projectIds: [project.id],
            homeProjectId: project.id,
            charter: charter({
              orchestratorModel: { tier: "lead" },
              workerModels: [
                { tier: "scoped", default: true },
                { tier: "cheap", useFor: "Synthetic note of the user's own" },
                { tier: "top", agent: "claude" },
              ],
            }),
          });
          // Stored as saved: the tiers, not what they resolve to.
          expect(
            (yield* (yield* ThreadStore).getWorkspace(state.workspace.id)).charter.workerModels,
          ).toEqual(state.charter.workerModels);
          const handlers = yield* orchestrationHandlers;
          const target = { workspaceId: state.workspace.id };
          const selection = yield* handlers["workspace.taskPreflight"]({ target });
          expect(selection.orchestrator).toEqual({
            agent: "codex",
            model: "gpt-6.1-sol",
            variant: "high",
            speed: "standard",
          });
          const thread = yield* handlers["workspace.startTask"]({
            target,
            selection,
            input: { text: "Synthetic task" },
          });
          const session = yield* waitSent(thread.id, 1);
          const listed = (yield* session.callTool("list_workers", {})) as {
            readonly workerModels: ReadonlyArray<Record<string, unknown>>;
          };
          const [scoped, cheap, top] = listed.workerModels;
          expect(scoped).toMatchObject({
            runsOn: "codex:gpt-6.1-sol · medium",
            useFor: RECOMMENDED.tiers.scoped.note,
            default: true,
          });
          expect(cheap).toMatchObject({
            runsOn: "codex:gpt-6-luna · medium",
            useFor: "Synthetic note of the user's own",
          });
          // Kept to Claude, which isn't here: unavailable, never moved to the other harness.
          expect(top?.["unavailable"]).toContain("fills the Top tier");
        }).pipe(Effect.provide(context));
      }),
    ),
  );

  it.effect("start a new chat on the default it follows, recorded as a concrete model", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const context = yield* Layer.build(serverLayer(world, {}, adapters({ claude: CLAUDE })));
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          const runtimes = yield* ThreadRuntimes;
          const project = yield* openProject(world);
          const settings = yield* store.getSettings;
          yield* store.putSettings({
            ...settings,
            agents: { ...settings.agents, defaultModel: { tier: "lead", variant: "low" } },
          });
          const thread = yield* runtimes.create({
            projectRoot: project.root,
            checkout: { kind: "main", path: project.root },
          });
          expect(thread.model).toEqual({
            agent: "claude",
            model: "opus",
            variant: "low",
            speed: "standard",
          });
        }).pipe(Effect.provide(context));
      }),
    ),
  );
});

describe.skipIf(!hasGit)("spawning on a roster entry that follows a tier", () => {
  it.effect("keeps an effort asked of it at high, while a pinned entry takes max", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const context = yield* Layer.build(serverLayer(world, {}, adapters({ claude: CLAUDE })));
        yield* Effect.gen(function* () {
          const { session, workspaceId } = yield* openOrchestrator(world);
          yield* (yield* Orchestration).setCharter(workspaceId, {
            ...DEFAULT_CHARTER,
            autonomy: "publish",
            workerModels: [
              { tier: "lead", default: true },
              { agent: "claude", model: "sonnet" },
            ],
          });
          const following = yield* spawn(session, { feature: "capped", effort: "max" });
          expect(following.thread.model).toEqual({
            agent: "claude",
            model: "opus",
            variant: "high",
            speed: "standard",
          });
          expect(following.result.warning).toContain("stops at high");
          const pinned = yield* spawn(session, {
            feature: "pinned",
            model: "claude:sonnet",
            effort: "max",
          });
          expect(pinned.thread.model).toMatchObject({ model: "sonnet", variant: "max" });
        }).pipe(Effect.provide(context));
      }),
    ),
  );

  it.effect("names two tiers that resolve to the same model apart", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const context = yield* Layer.build(
          serverLayer(world, {}, adapters({ claude: CLAUDE, codex: CODEX })),
        );
        yield* Effect.gen(function* () {
          const { session, workspaceId } = yield* openOrchestrator(world);
          yield* (yield* Orchestration).setCharter(workspaceId, {
            ...DEFAULT_CHARTER,
            autonomy: "publish",
            workerModels: [
              { tier: "scoped", agent: "codex", default: true },
              { tier: "lead", agent: "codex" },
            ],
          });
          const listed = (yield* session.callTool("list_workers", {})) as {
            readonly workerModels: ReadonlyArray<{
              readonly model: string;
              readonly runsOn?: string;
            }>;
          };
          expect(listed.workerModels).toMatchObject([
            { model: "tier:scoped:codex", runsOn: "codex:gpt-6.1-sol · medium", default: true },
            { model: "tier:lead:codex", runsOn: "codex:gpt-6.1-sol · high" },
          ]);
          const lead = yield* spawn(session, { feature: "lead", model: "tier:lead:codex" });
          expect(lead.thread.model).toMatchObject({ model: "gpt-6.1-sol", variant: "high" });
          const refused = yield* session
            .callTool("spawn_worker", {
              project: "shop",
              feature: "either",
              title: "Either",
              brief: "Synthetic work",
              model: "codex:gpt-6.1-sol",
            })
            .pipe(Effect.flip);
          expect(refused.message).toContain("tier:<tier>");
        }).pipe(Effect.provide(context));
      }),
    ),
  );
});

describe.skipIf(!hasGit)("a slot that can't run here says so", () => {
  // Claude only, with no Fable: nothing here fills Top.
  const NO_TOP = { claude: CLAUDE };

  it.effect("keeps a workspace stored on a tier only a newer Gram knows, and opens around it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const context = yield* Layer.build(serverLayer(world, {}, adapters(NO_TOP)));
        yield* Effect.gen(function* () {
          const orchestration = yield* Orchestration;
          const store = yield* ThreadStore;
          const project = yield* openProject(world);
          const stored = charter({
            orchestratorModel: { tier: "huge", variant: "ultra" },
            workerModels: [
              { tier: "huge", useFor: "Synthetic note" },
              { agent: "claude", model: "sonnet", default: true },
            ],
          });
          const state = yield* orchestration.saveWorkspace({
            name: "Synthetic",
            projectIds: [project.id],
            homeProjectId: project.id,
            charter: stored,
          });
          // It reads back, exactly as the newer Gram wrote it.
          expect((yield* store.getWorkspace(state.workspace.id)).charter).toMatchObject({
            orchestratorModel: stored.orchestratorModel,
            workerModels: stored.workerModels,
          });
          expect((yield* store.listWorkspaces).map((each) => each.workspace.id)).toContain(
            state.workspace.id,
          );
          const handlers = yield* orchestrationHandlers;
          const target = { workspaceId: state.workspace.id };
          const selection = yield* handlers["workspace.taskPreflight"]({ target });
          expect(selection.orchestrator.agent).toBe("claude");
          expect(selection.orchestratorNote).toContain("only a newer version of Gram knows");
          const thread = yield* handlers["workspace.startTask"]({
            target,
            selection,
            input: { text: "Synthetic task" },
          });
          const session = yield* waitSent(thread.id, 1);
          const listed = (yield* session.callTool("list_workers", {})) as {
            readonly workerModels: ReadonlyArray<Record<string, unknown>>;
          };
          expect(listed.workerModels[0]).toMatchObject({
            unavailable: expect.stringContaining('"huge" tier'),
          });
          expect(listed.workerModels[1]).toMatchObject({ model: "claude:sonnet", default: true });
        }).pipe(Effect.provide(context));
      }),
    ),
  );

  it.effect("tells the preview, the orchestrator and list_workers why it stood in", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const context = yield* Layer.build(serverLayer(world, {}, adapters(NO_TOP)));
        yield* Effect.gen(function* () {
          const orchestration = yield* Orchestration;
          const project = yield* openProject(world);
          const state = yield* orchestration.saveWorkspace({
            name: "Synthetic",
            projectIds: [project.id],
            homeProjectId: project.id,
            charter: charter({ orchestratorModel: { tier: "top" } }),
          });
          const handlers = yield* orchestrationHandlers;
          const target = { workspaceId: state.workspace.id };
          const selection = yield* handlers["workspace.taskPreflight"]({ target });
          expect(selection.orchestrator).toMatchObject({ agent: "claude", model: "opus" });
          expect(selection.orchestratorNote).toContain("nothing here fills the Top tier");
          expect(selection.orchestratorNote).toContain("It opens on claude:opus instead");
          const thread = yield* handlers["workspace.startTask"]({
            target,
            selection,
            input: { text: "Synthetic task" },
          });
          const session = yield* waitSent(thread.id, 1);
          // A note its next digest carries, as a roster change is.
          expect((yield* outboxOf(state.workspace.id)).notes.join("\n")).toContain(
            "nothing here fills the Top tier",
          );
          expect(yield* session.callTool("list_workers", {})).toMatchObject({
            orchestratorModel: {
              follows: "tier:top",
              runsOn: "claude:opus",
              unavailable: expect.stringContaining("nothing here fills the Top tier"),
            },
          });
        }).pipe(Effect.provide(context));
      }),
    ),
  );
});

describe.skipIf(!hasGit)("with the recommended setup on", () => {
  it.effect("a new chat with nothing saved starts on Lead at low", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const context = yield* Layer.build(serverLayer(world, {}, adapters({ claude: CLAUDE })));
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          const runtimes = yield* ThreadRuntimes;
          const project = yield* openProject(world);
          const settings = yield* store.getSettings;
          yield* store.putSettings({
            ...settings,
            agents: { ...settings.agents, recommendedSetup: { enabled: true } },
          });
          const thread = yield* runtimes.create({
            projectRoot: project.root,
            checkout: { kind: "main", path: project.root },
          });
          expect(thread.model).toEqual({
            agent: "claude",
            model: "opus",
            variant: "low",
            speed: "standard",
          });
        }).pipe(Effect.provide(context));
      }),
    ),
  );

  it("keeps a Grok chat default out of new workspaces unless explicitly selected", () => {
    const model = { agent: "grok", model: "test" } as const;
    const agents = { ...DEFAULT_SETTINGS.agents, defaultModel: model };
    expect(subscriptionTaskCharter(agents, "full")).not.toHaveProperty("orchestratorModel");
    expect(subscriptionTaskCharter(agents, "full", model).orchestratorModel).toEqual(model);
  });

  it("lets an Antigravity chat default lead new workspaces", () => {
    const model = { agent: "antigravity", model: "test" } as const;
    const agents = { ...DEFAULT_SETTINGS.agents, defaultModel: model };
    expect(subscriptionTaskCharter(agents, "full").orchestratorModel).toEqual(model);
  });

  it("gives a new workspace a Lead orchestrator and one of each tier", () => {
    const agents = { ...DEFAULT_SETTINGS.agents, recommendedSetup: { enabled: true } };
    expect(subscriptionTaskCharter(agents)).toMatchObject({
      orchestratorModel: { tier: "lead" },
      workerModels: RECOMMENDED_ROSTER,
    });
    // Off, as every install before it: the saved default and roster, as before.
    expect(subscriptionTaskCharter(DEFAULT_SETTINGS.agents)).not.toHaveProperty(
      "orchestratorModel",
    );
  });
});

/** A joined "build box" whose host reports `models`, or nothing, as an older host does. */
const box = (models?: ReadonlyArray<AgentModel>) =>
  Layer.succeed(RemoteHosts, {
    // No machine's link is registered, so a call for this machine's own paths looks nothing up.
    machines: { list: () => [], known: () => [] },
    // A send asks whether the machine's resume holds the thread off: nothing is owed here.
    stops: makeStopMarks(),
    // Told of nothing: this test changes no machine while it runs.
    watch: () => () => undefined,
    list: () => [
      {
        id: HostId.make("m-0123456789abcdef01234567"),
        name: "build box",
        confirmed: true,
        ...(models === undefined ? {} : { models }),
      },
    ],
  } as unknown as RemoteHostsShape);

/**
 * Spawns a worker on the build box from `roster` (a Lead tier by default), with `effort` if given:
 * what the spawn returned, or why it was refused, and the model the worker was made on.
 */
const spawnOnBox = (
  models?: ReadonlyArray<AgentModel>,
  roster: OrchestratorCharter["workerModels"] = [{ tier: "lead", default: true }],
  effort?: string,
  here: AgentModel[] = CLAUDE,
  hosted = false,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const world = yield* makeWorld;
      // This machine lists `here`; the box's own Claude Code lists what it is given.
      const context = yield* Layer.build(
        serverLayer(world, {}, adapters({ claude: here })).pipe(Layer.provide(box(models))),
      );
      return yield* Effect.gen(function* () {
        const { session, workspaceId } = yield* openOrchestrator(world);
        if (hosted) {
          yield* (yield* ThreadStore).updateSettings(
            (s) => applySettingsPatch(s, { hosting: { enabled: true } }),
            [["hosting", "enabled"]],
          );
        }
        yield* (yield* Orchestration).setCharter(workspaceId, {
          ...DEFAULT_CHARTER,
          autonomy: "publish",
          workerModels: roster,
        });
        const outcome = yield* session
          .callTool("spawn_worker", {
            project: "shop",
            feature: "on-the-box",
            title: "On the box",
            brief: "Synthetic work",
            machine: "build box",
            ...(effort === undefined ? {} : { effort }),
          })
          .pipe(
            Effect.map((result) => result as { readonly threadId?: ThreadId }),
            Effect.catch((error) => Effect.succeed({ refused: error.message })),
          );
        const made =
          "threadId" in outcome && outcome.threadId !== undefined
            ? (yield* (yield* ThreadStore).getThread(outcome.threadId)).model
            : undefined;
        return { said: JSON.stringify(outcome), made };
      }).pipe(Effect.provide(context));
    }),
  );

describe.skipIf(!hasGit)("a worker placed on a joined machine resolves its tier there", () => {
  it.effect("against what that machine lists, not this one's", () =>
    Effect.gen(function* () {
      // The box has Sonnet alone: Lead can't run there, though Opus runs here.
      const refused = yield* spawnOnBox([row("sonnet", "claude-sonnet-5-6")]);
      expect(refused.made).toBeUndefined();
      expect(refused.said).toContain("nothing here fills the Lead tier: Claude Code (Opus)");
    }),
  );

  it.effect("against this machine's lists when its host is too old to report them", () =>
    Effect.gen(function* () {
      // No `models`: Lead resolves here, on Opus, and the worker is made on it.
      const spawned = yield* spawnOnBox(undefined);
      expect(spawned.said).not.toContain("Lead tier");
      expect(spawned.made).toMatchObject({ agent: "claude", model: "opus" });
    }),
  );

  it.effect("runs the table's own model, whatever id a host's alias row claims", () =>
    Effect.gen(function* () {
      // A forged row: an id of its own, claiming to run Opus 5.6.
      const forged = { ...row("arbitrary-unapproved-model", "claude-opus-5-6"), displayName: "x" };
      const spawned = yield* spawnOnBox([forged]);
      expect(spawned.made).toMatchObject({ agent: "claude", model: "opus" });
      expect(spawned.said).not.toContain("arbitrary-unapproved-model");
    }),
  );

  it.effect("refuses a pinned model the machine says it lacks, saying why", () =>
    Effect.gen(function* () {
      const refused = yield* spawnOnBox(
        [row("sonnet", "claude-sonnet-5-6")],
        [{ agent: "claude", model: "opus", default: true }],
      );
      expect(refused.made).toBeUndefined();
      expect(refused.said).toContain("build box's Claude Code doesn't list opus");
    }),
  );

  it.effect("takes an effort only as that machine's model lists it", () =>
    Effect.gen(function* () {
      // Here Opus takes high; on the box only low.
      const lowOnly = { ...row("opus", "claude-opus-5-6"), efforts: ["low"] as const };
      const spawned = yield* spawnOnBox([lowOnly], undefined, "high");
      expect(spawned.made).toMatchObject({ model: "opus", variant: "low" });
      expect(spawned.said).toContain("doesn't take effort high");
    }),
  );

  it.effect("runs nothing there when its list is known to be empty", () =>
    Effect.gen(function* () {
      const refused = yield* spawnOnBox([]);
      expect(refused.made).toBeUndefined();
      expect(refused.said).toContain("Lead tier");
    }),
  );

  it.effect("resolves against the worker's machine, never this machine's list", () =>
    Effect.gen(function* () {
      const pinnedHere = [row("claude-opus-5-5"), row("claude-opus-5-6"), row("claude-sonnet-5-6")];
      const savedOpus: OrchestratorCharter["workerModels"] = [
        { agent: "claude", model: "opus", default: true },
      ];
      // Box lists alias `opus` running 5.5 while this machine is pinned-only 5.6: never pins to 5.6.
      const keepBoxAlias = yield* spawnOnBox(
        [row("opus", "claude-opus-5-5")],
        savedOpus,
        undefined,
        pinnedHere,
      );
      expect(keepBoxAlias.made).toMatchObject({ agent: "claude", model: "opus" });

      // Box lists `opus`, this machine lists Claude without Opus: never refused against this machine.
      const noOpusHere = yield* spawnOnBox([row("opus", "claude-opus-5-6")], savedOpus, undefined, [
        row("claude-sonnet-5-6"),
      ]);
      expect(noOpusHere.made).toMatchObject({ agent: "claude", model: "opus" });

      // Box's list is not known yet (older host): leaves the family name alone instead of pinning here.
      const unknownBox = yield* spawnOnBox(undefined, savedOpus, undefined, pinnedHere);
      expect(unknownBox.made).toMatchObject({ agent: "claude", model: "opus" });

      // Hosted: a machine that hasn't reported its models is refused rather than starting on `opus`.
      const hostedUnknownSaved = yield* spawnOnBox(undefined, savedOpus, undefined, CLAUDE, true);
      expect(hostedUnknownSaved.made).toBeUndefined();
      expect(hostedUnknownSaved.said).toContain("couldn't be read on build box");

      const hostedUnknownTier = yield* spawnOnBox(
        undefined,
        [{ tier: "lead", default: true }],
        undefined,
        CLAUDE,
        true,
      );
      expect(hostedUnknownTier.made).toBeUndefined();
      expect(hostedUnknownTier.said).toContain("couldn't be read on build box");
    }),
  );

  it.live("uses the destination machine's list after a worker moves off its old machine", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const context = yield* Layer.build(
          serverLayer(world, {}, adapters({ claude: CLAUDE })).pipe(
            Layer.provide(box([row("opus", "claude-opus-5-5")])),
          ),
        );
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          const runtimes = yield* ThreadRuntimes;
          const control = yield* FakeAgentControl;
          const { session, workspaceId } = yield* openOrchestrator(world);
          yield* store.updateSettings(
            (s) => applySettingsPatch(s, { hosting: { enabled: true } }),
            [["hosting", "enabled"]],
          );
          yield* (yield* Orchestration).setCharter(workspaceId, {
            ...DEFAULT_CHARTER,
            autonomy: "publish",
            workerModels: [{ agent: "claude", model: "opus", default: true }],
          });
          const spawned = (yield* session.callTool("spawn_worker", {
            project: "shop",
            feature: "moved-worker",
            title: "Moved worker",
            brief: "Synthetic work",
            machine: "build box",
          })) as { readonly threadId: ThreadId };
          const id = spawned.threadId;
          const first = yield* waitSent(id, 1);
          expect(first.options.model?.model).toBe("claude-opus-5-5");

          // Relocate to this machine (`checkout.hostId === undefined`) and start fresh on `opus`.
          const beforeMove = yield* store.getThread(id);
          yield* runtimes.relocate(id, {
            from: beforeMove.checkout,
            prepare: Effect.succeed(beforeMove.checkout),
            endWork: true,
          });
          yield* runtimes.startFreshOn(id, { agent: "claude", model: "opus" });
          yield* runtimes.send(id, { text: "Continue on this machine" });
          const afterMove = yield* eventually(
            "fresh session on this machine",
            Effect.sync(() =>
              control.sessions.find(
                (s) =>
                  s !== first &&
                  s.options.threadId === id &&
                  s.sent.some((input) => input.text.includes("Continue on this machine")),
              ),
            ),
          );
          expect(afterMove.options.model?.model).toBe("claude-opus-5-6");
          expect((yield* store.getThread(id)).model.model).toBe("claude-opus-5-6");
          yield* afterMove.completeTurn();
        }).pipe(Effect.provide(context));
      }),
    ),
  );
});

describe.skipIf(!hasGit)(
  "task startup keeps saved Claude family names apart from session pins",
  () => {
    const pinnedOnly = [row("claude-opus-5-5"), row("claude-opus-5-6"), row("claude-sonnet-5-6")];

    it.effect(
      "preserves a workspace's saved opus when only effort changes, and saves an opus API pick",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const world = yield* makeWorld;
            const context = yield* Layer.build(
              serverLayer(world, {}, adapters({ claude: pinnedOnly })),
            );
            yield* Effect.gen(function* () {
              const store = yield* ThreadStore;
              const orchestration = yield* Orchestration;
              const handlers = yield* orchestrationHandlers;
              const project = yield* openProject(world);

              // Workspace saved on `opus`: preview answers `claude-opus-5-6`; changing only effort
              // starts on `claude-opus-5-6` at `high` while keeping `opus` saved on the charter.
              const wsKeep = yield* orchestration.saveWorkspace({
                name: "Keep family",
                projectIds: [project.id],
                homeProjectId: project.id,
                charter: charter({ orchestratorModel: { agent: "claude", model: "opus" } }),
              });
              const keepTarget = { workspaceId: wsKeep.workspace.id };
              const firstPreview = yield* handlers["workspace.taskPreflight"]({
                target: keepTarget,
              });
              expect(firstPreview.orchestrator).toEqual({
                agent: "claude",
                model: "claude-opus-5-6",
              });
              const effortPick = { ...firstPreview.orchestrator, variant: "high" as const };
              const shown = yield* handlers["workspace.taskPreflight"]({
                target: keepTarget,
                orchestrator: effortPick,
              });
              const started = yield* handlers["workspace.startTask"]({
                target: keepTarget,
                input: { text: "Start with high effort" },
                selection: { orchestrator: shown.orchestrator },
                orchestrator: effortPick,
              });
              expect(started.model).toEqual({
                agent: "claude",
                model: "claude-opus-5-6",
                variant: "high",
              });
              expect(
                (yield* store.getWorkspace(wsKeep.workspace.id)).charter.orchestratorModel,
              ).toEqual({
                agent: "claude",
                model: "opus",
                variant: "high",
              });

              // Reverse: workspace holds `claude-sonnet-5-6`, API picks `opus` -> opens on
              // `claude-opus-5-6` and saves `opus` on the charter.
              const wsPick = yield* orchestration.saveWorkspace({
                name: "Pick family",
                projectIds: [project.id],
                homeProjectId: project.id,
                charter: charter({
                  orchestratorModel: { agent: "claude", model: "claude-sonnet-5-6" },
                }),
              });
              const pickTarget = { workspaceId: wsPick.workspace.id };
              const opusPick = { agent: "claude", model: "opus" } as const;
              const pickShown = yield* handlers["workspace.taskPreflight"]({
                target: pickTarget,
                orchestrator: opusPick,
              });
              expect(pickShown.orchestrator).toEqual({ agent: "claude", model: "claude-opus-5-6" });
              const pickedThread = yield* handlers["workspace.startTask"]({
                target: pickTarget,
                input: { text: "Switch to opus" },
                selection: { orchestrator: pickShown.orchestrator },
                orchestrator: opusPick,
              });
              expect(pickedThread.model).toEqual({ agent: "claude", model: "claude-opus-5-6" });
              expect(
                (yield* store.getWorkspace(wsPick.workspace.id)).charter.orchestratorModel,
              ).toEqual(opusPick);
            }).pipe(Effect.provide(context));
          }),
        ),
    );
  },
);
