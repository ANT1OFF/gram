import { describe, expect, it } from "@effect/vitest";
import {
  autonomyOf,
  DISCOVER_MESSAGE,
  InvalidState,
  type ThreadId,
  WORKSPACE_MACHINE_NOT_RUNNING,
  type WorkspaceId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import { mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { hasGit, makeRepo, run } from "../git/test-repo.ts";
import type { OrchestrationKit } from "../orchestration/service/kit.ts";
import { makeStartNew } from "../orchestration/service/start-new.ts";
import { Orchestration } from "../orchestration/service.ts";
import {
  GIT_HEAVY,
  makeWorld,
  waitReal,
  withServer,
  type World,
} from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { EmbedInbound, type EmbedHandler } from "./inbound.ts";
import { workspaceMachineName } from "./workspace-machines.ts";
import { workspaceIdOfStart, WorkspaceStartsInboundLive } from "./workspace-starts.ts";

const person = { id: "user-7", name: "Ada" };
const start = {
  person,
  key: "p-1",
  repositories: ["acme/api", "https://github.com/acme/web"],
  text: "Plan the new endpoint.",
};

interface Started {
  readonly workspaceId: WorkspaceId;
  readonly threadId: ThreadId;
  readonly name: string;
  readonly autonomy: string;
  readonly created: boolean;
  readonly unsent?: string;
  readonly undiscovered?: string;
  readonly error?: string;
}

/** The route's own handler, with clones of acme/api and acme/web already there. */
const served = (world: World) =>
  Effect.gen(function* () {
    const clones = join(world.dir, "clones");
    mkdirSync(clones, { recursive: true });
    for (const name of ["api", "web"]) {
      renameSync(makeRepo(join(world.dir, `made-${name}`)), join(clones, name));
      run(join(clones, name), "remote", "add", "origin", `https://github.com/acme/${name}`);
    }
    const store = yield* ThreadStore;
    yield* store.updateSettings(
      (settings) => ({ ...settings, agents: { ...settings.agents, cloneFolder: clones } }),
      [["agents", "cloneFolder"]],
    );
    const handlers = new Map<string, EmbedHandler>();
    yield* Layer.build(
      WorkspaceStartsInboundLive.pipe(
        Layer.provide(
          Layer.succeed(EmbedInbound, {
            route: (_method, name, handler) => Effect.sync(() => void handlers.set(name, handler)),
            respond: () => Effect.succeed(undefined),
          }),
        ),
      ),
    );
    const handler = handlers.get("workspace-starts")!;
    expect(handlers.get("workspace-environment-starts")).toBe(handler);
    return (body: Record<string, unknown>) =>
      Effect.map(handler(body), (answered) => ({
        status: answered.status,
        body: answered.body as Started,
      }));
  });

const sentTo = (threadId: ThreadId, text: string) =>
  Effect.map(FakeAgentControl, (control) =>
    control.sessions
      .filter((session) => session.options.threadId === threadId)
      .flatMap((session) =>
        [...session.sent, ...session.steered].filter((input) => input.text.includes(text)),
      ),
  );

describe.skipIf(!hasGit)("a workspace a person signed in outside starts", GIT_HEAVY, () => {
  it.effect("has every repository, the first as home, and takes the first message once", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const call = yield* served(world);
          const store = yield* ThreadStore;
          const both = yield* Effect.all([call(start), call(start)], { concurrency: "unbounded" });
          expect(both.map(({ status }) => status)).toEqual([200, 200]);
          const made = both[0].body;
          expect(both[1].body).toEqual(made);
          expect(made).toMatchObject({ name: "api", created: true });
          expect(made).not.toHaveProperty("unsent");

          const projects = yield* store.listProjects;
          const { workspace, charter } = yield* store.getWorkspace(made.workspaceId);
          expect(
            workspace.projectIds.map((id) => projects.find((project) => project.id === id)?.name),
          ).toEqual(["api", "web"]);
          expect(workspace.homeProjectId).toBe(workspace.projectIds[0]);
          expect(workspace.orchestratorThreadId).toBe(made.threadId);
          expect(made.autonomy).toBe(autonomyOf(charter));
          expect((yield* store.getThread(made.threadId)).role).toBe("orchestrator");

          yield* waitReal(
            "the first message",
            Effect.map(sentTo(made.threadId, start.text), (sent) => sent.length === 1),
          );
          const again = yield* call(start);
          expect(again.body).toEqual({ ...made, created: false });
          expect(yield* sentTo(made.threadId, start.text)).toHaveLength(1);
          expect(yield* store.listWorkspaces).toHaveLength(1);
          const recorded = yield* store.listActorEvents({ limit: 10 });
          expect(recorded.map(({ action, actor }) => [action, actor.id])).toEqual([
            ["workspace.start", "user-7"],
          ]);

          const other = yield* call({ ...start, person: { id: "user-8" } });
          expect(other.body.workspaceId).not.toBe(made.workspaceId);
          expect(other.body.name).toBe("api (2)");
        }),
      );
    }),
  );

  it.effect("gives the first message's files to its orchestrator, once", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const call = yield* served(world);
          const attachments = [
            { name: "plan.md", mediaType: "text/markdown", data: btoa("# Plan") },
          ];
          const { text: _text, ...quiet } = start;
          expect((yield* call({ ...quiet, attachments })).status).toBe(400);
          const made = yield* call({ ...start, attachments });
          expect(made.body).toMatchObject({ created: true, attached: 1 });
          expect(made.body).not.toHaveProperty("unsent");
          yield* waitReal(
            "the first message",
            Effect.map(sentTo(made.body.threadId, start.text), (sent) => sent.length === 1),
          );
          const [sent] = yield* sentTo(made.body.threadId, start.text);
          expect(sent!.attachments).toMatchObject([{ name: "plan.md" }]);
          expect(readFileSync(sent!.attachments![0]!.path, "utf8")).toBe("# Plan");
          const again = yield* call({ ...start, attachments });
          expect(again.body).toMatchObject({ created: false, attached: 1 });
          const bare = { ...start, key: "p-bare", text: "Read it later." };
          expect((yield* call(bare)).body).not.toHaveProperty("attached");
          const asked = yield* call({ ...bare, attachments });
          expect(asked.body).toMatchObject({ created: false });
          expect(asked.body).not.toHaveProperty("attached");
          expect(asked.body).not.toHaveProperty("unsent");
          expect(yield* sentTo(made.body.threadId, start.text)).toHaveLength(1);
        }),
      );
    }),
  );

  it.effect(
    "takes a name, an autonomy and a model, needs no message, and says when one wasn't sent",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const call = yield* served(world);
            const store = yield* ThreadStore;
            const { text: _text, ...quiet } = start;
            const model = { agent: "claude", model: "opus" };
            const made = yield* call({
              ...quiet,
              name: " Payments ",
              autonomy: "supervised",
              model,
            });
            expect(made.body).toMatchObject({
              name: "Payments",
              autonomy: "supervised",
              created: true,
            });
            const { charter } = yield* store.getWorkspace(made.body.workspaceId);
            expect(charter.autonomy).toBe("supervised");
            expect(charter.orchestratorModel).toMatchObject(model);

            expect((yield* call({ ...quiet, text: "First." })).body).not.toHaveProperty("unsent");
            const changed = yield* call({ ...quiet, text: "Something else." });
            expect(changed.status).toBe(200);
            expect(changed.body.unsent).toContain("already used");
          }),
        );
      }),
  );

  it.effect("takes the workers' model, and asks once for a survey", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const call = yield* served(world);
          const store = yield* ThreadStore;
          const workerModel = { agent: "claude", model: "sonnet" };
          const asked = { ...start, workerModel, discover: true };
          const made = yield* call(asked);
          expect(made.body).toMatchObject({ created: true });
          expect(made.body).not.toHaveProperty("undiscovered");
          const { charter } = yield* store.getWorkspace(made.body.workspaceId);
          expect(charter.workerModels?.filter((each) => each.default === true)).toEqual([
            { ...workerModel, default: true },
          ]);
          yield* waitReal(
            "the survey",
            Effect.map(sentTo(made.body.threadId, DISCOVER_MESSAGE), (sent) => sent.length === 1),
          );
          expect((yield* call(asked)).body).toEqual({ ...made.body, created: false });
          expect(yield* sentTo(made.body.threadId, DISCOVER_MESSAGE)).toHaveLength(1);

          const plain = yield* call({ ...start, key: "p-plain" });
          expect(yield* sentTo(plain.body.threadId, DISCOVER_MESSAGE)).toHaveLength(0);
        }),
      );
    }),
  );

  it.effect("makes nothing for a body that isn't one, or when its orchestrator can't open", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const call = yield* served(world);
          const orchestration = yield* Orchestration;
          for (const body of [
            { ...start, person: undefined },
            { ...start, key: "has a space" },
            { ...start, repositories: [] },
            { ...start, repositories: ["not a repo"] },
            { ...start, text: " " },
            { ...start, name: "x".repeat(101) },
            { ...start, autonomy: "everything" },
            { ...start, model: "opus" },
            { ...start, workerModel: "opus" },
            { ...start, discover: "yes" },
          ])
            expect((yield* call(body)).status).toBe(400);
          const control = yield* FakeAgentControl;
          expect(control.sessions).toHaveLength(0);

          const model = { agent: "grok", model: "grok-4" };
          const refused = yield* call({ ...start, model, autonomy: "supervised" });
          expect(refused.status).toBe(409);
          expect(refused.body.error).not.toBe("");
          expect(yield* orchestration.listWorkspaces).toHaveLength(0);

          const store = yield* ThreadStore;
          const project = yield* store.ensureProject({ root: world.repo, name: "shop" });
          let putAway = "";
          const startNew = makeStartNew(
            {
              store,
              registryLock: yield* Semaphore.make(1),
              projectsOf: () => Effect.succeed([project]),
              findThread: () => Effect.succeed(undefined),
              workspacesChanged: Effect.void,
            } as unknown as OrchestrationKit,
            {
              checkCharter: () => Effect.succeed({} as never),
              machineReady: () => Effect.fail(new InvalidState({ message: "Its machine is off." })),
              open: () => Effect.fail(new InvalidState({ message: "It can't open." })),
              removeWorkspace: (id) => {
                putAway = id;
                return orchestration.removeWorkspace(id);
              },
            },
          );
          const workspaceId = workspaceIdOfStart(person.id, "p-closed");
          const closed = yield* Effect.flip(
            startNew({ workspaceId, projects: Effect.succeed([project]) }),
          );
          expect(closed).toMatchObject({ message: "It can't open." });
          expect(putAway).toBe(workspaceId);
          expect(yield* orchestration.listWorkspaces).toHaveLength(0);
          putAway = "";
          const waiting = yield* Effect.flip(
            startNew({ workspaceId, projects: Effect.succeed([project]), environment: "env-node" }),
          );
          expect(waiting).toMatchObject({ message: "Its machine is off." });
          expect(putAway).toBe("");
          expect(yield* orchestration.listWorkspaces).toHaveLength(0);
          expect((yield* call({ ...start, environment: "env-node" })).status).toBe(409);
          expect((yield* call({ ...start, environment: "../etc" })).status).toBe(400);
          expect((yield* call(start)).body).toMatchObject({ name: "api", created: true });
        }),
      );
    }),
  );

  it.effect("names the machine to start for one whose own isn't online", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const orchestration = yield* Orchestration;
          const call = yield* served(world).pipe(
            Effect.provideService(Orchestration, {
              ...orchestration,
              startNew: () =>
                Effect.fail(
                  new InvalidState({ message: `${WORKSPACE_MACHINE_NOT_RUNNING}. Wait.` }),
                ),
            }),
          );
          const workspace = workspaceIdOfStart(person.id, start.key);
          // A platform works these out for itself, so they stay as they are.
          expect(workspaceMachineName("user-7", workspaceIdOfStart("user-7", "p-1"))).toBe(
            "workspace-fc73eb2b41",
          );
          const waiting = yield* call({ ...start, environment: "env-node" });
          expect(waiting).toMatchObject({
            status: 409,
            body: { machine: { workspace, name: workspaceMachineName(person.id, workspace) } },
          });
          expect((yield* call(start)).body).not.toHaveProperty("machine");
        }),
      );
    }),
  );

  it.effect("says so when the agent may or may not have taken the message", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const call = yield* served(world);
          const control = yield* FakeAgentControl;
          const { text: _text, ...quiet } = start;
          const { threadId } = (yield* call(quiet)).body;
          yield* waitReal(
            "a running turn",
            Effect.map(sentTo(threadId, ""), (sent) => sent.length > 0),
          );
          yield* control.setSteerFails("unconfirmed");
          const told = yield* call(start);
          expect(told.status).toBe(200);
          expect(told.body.unsent).toContain("hasn't confirmed");
        }),
      );
    }),
  );

  it.effect("opens an orchestrator again for one cut off before it had one", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const call = yield* served(world);
          const orchestration = yield* Orchestration;
          const store = yield* ThreadStore;
          const project = yield* store.ensureProject({ root: world.repo, name: "shop" });
          const saved = yield* orchestration.saveWorkspace({
            name: "Cut off",
            projectIds: [project.id],
            homeProjectId: project.id,
          });
          const id = workspaceIdOfStart(person.id, start.key);
          yield* store.putWorkspace({ ...saved, workspace: { ...saved.workspace, id } });

          const repositories = ["acme/removed-since"];
          const opened = yield* call({ ...start, repositories });
          expect(opened.body).toMatchObject({ workspaceId: id, name: "Cut off", created: true });
          const again = yield* call({ ...start, repositories });
          expect(again.body).toEqual({ ...opened.body, created: false });
        }),
      );
    }),
  );
});
