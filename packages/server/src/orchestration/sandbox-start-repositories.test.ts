// What an embedder's host provider is told, in a worker machine's start, of the repositories the
// worker works in (`options.repositories`): through the real spawn, a fake provider on loopback.

import { createServer, type Server } from "node:http";
import * as nodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_CHARTER, HostId, LOCAL_HOST_ID } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeOnDemandHosts, OnDemand } from "../embedding/on-demand.ts";
import { hasGit, makeRepo, run } from "../git/test-repo.ts";
import { ServerWork } from "../host/ownership.ts";
import { RemoteHosts, type RemoteHostsShape } from "../host/remote-hosts.ts";
import { makeStopMarks } from "../host/stop-marks.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { Orchestration } from "./service.ts";
import { completeTurn, makeWorld, serverLayer, waitSent, type World } from "./test-harness.ts";

const MACHINE = HostId.make("m-0123456789abcdef01234567");
const ORCHESTRATORS = HostId.make("m-89abcdef0123456789abcdef");

interface Asked {
  readonly path: string;
  readonly body: {
    readonly name?: string;
    readonly options?: Record<string, unknown>;
  };
}

/** A provider that offers no choices and starts what it is asked; what it was asked, in order. */
const fakeProvider = (started: { name?: string }) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ server: Server; url: string; asked: Array<Asked> }>((resolve) => {
          const asked: Array<Asked> = [];
          const server = createServer((req, res) => {
            let text = "";
            req.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
            req.on("end", () => {
              const body = (text === "" ? {} : JSON.parse(text)) as Asked["body"];
              asked.push({ path: req.url ?? "", body });
              if (req.url === "/hosts/start" && body.name !== undefined) started.name = body.name;
              res.writeHead(req.url === "/hosts/choices" ? 404 : 200, {
                "content-type": "application/json",
              });
              res.end("{}");
            });
          });
          server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            const port = typeof address === "object" && address !== null ? address.port : 0;
            resolve({ server, url: `http://127.0.0.1:${port}`, asked });
          });
        }),
    ),
    ({ server }) => Effect.sync(() => server.close()),
  );

/** A repository of the workspace's and its `origin`. */
interface Repo {
  readonly name: string;
  readonly origin: string;
}

/**
 * Spawns a worker on a machine of its own (`sandbox`) in a workspace of `repos`, from an
 * orchestrator on its person's machine, and gives back the options of each start the provider was
 * asked. The machine joins without Claude Code, so the spawn is refused once it comes: only its
 * start is looked at.
 */
const startsOf = (
  repos: ReadonlyArray<Repo>,
  spawn: { readonly project: string; readonly alsoIn?: ReadonlyArray<string> },
  sandbox: Record<string, unknown> = { own: true, reason: "A long build." },
) =>
  Effect.gen(function* () {
    const world: World = yield* makeWorld;
    world.owners = new Map([
      [LOCAL_HOST_ID, "grace"],
      [ORCHESTRATORS, "grace"],
      [MACHINE, "grace"],
    ]);
    const started: { name?: string } = {};
    const provider = yield* fakeProvider(started);
    const machine = () =>
      started.name === undefined
        ? []
        : [
            {
              id: MACHINE,
              name: started.name,
              confirmed: true,
              owner: "grace",
              onDemand: "worker",
              onlineSince: 1,
              tools: [{ tool: "claude", found: false }],
            },
          ];
    const remote = Layer.succeed(RemoteHosts, {
      machines: { list: () => [], known: () => [], get: () => undefined },
      stops: makeStopMarks(),
      watch: () => () => undefined,
      list: machine,
    } as unknown as RemoteHostsShape);
    const context = yield* Layer.build(
      serverLayer(world).pipe(
        Layer.provide(remote),
        Layer.provide(
          Layer.succeed(OnDemand)(makeOnDemandHosts({ url: provider.url, token: "synthetic" })),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const store = yield* ThreadStore;
      const orchestration = yield* Orchestration;
      const projects = [];
      for (const [index, repo] of repos.entries()) {
        const root = index === 0 ? world.repo : makeRepo(nodePath.join(world.dir, repo.name));
        run(root, "remote", "add", "origin", repo.origin);
        projects.push(yield* store.ensureProject({ root, name: repo.name }));
      }
      const state = yield* orchestration.saveWorkspace({
        name: "platform",
        projectIds: [projects[0]!.id, ...projects.slice(1).map((project) => project.id)],
        homeProjectId: projects[0]!.id,
      });
      yield* orchestration.setCharter(state.workspace.id, {
        ...DEFAULT_CHARTER,
        autonomy: "publish",
      });
      const thread = yield* orchestration.open({
        workspaceId: state.workspace.id,
      });
      const session = yield* waitSent(thread.id, 1);
      yield* completeTurn(session);
      yield* store.updateThread(thread.id, (each) => ({
        ...each,
        checkout: { ...each.checkout, hostId: ORCHESTRATORS },
      }));
      yield* session
        .callTool("spawn_worker", {
          ...spawn,
          feature: "heavy",
          title: "Heavy build",
          brief: "Synthetic work",
          clientRequestId: "heavy-1",
          sandbox,
        })
        .pipe(Effect.result);
    }).pipe(Effect.provide(context), Effect.provideService(ServerWork, true));
    return provider.asked
      .filter((each) => each.path === "/hosts/start")
      .map((each) => each.body.options ?? {});
  }).pipe(Effect.scoped);

describe.skipIf(!hasGit)("a worker machine's start names the worker's repositories", () => {
  it.effect(
    "names its project and its alsoIn, as each origin spells it",
    () =>
      Effect.gen(function* () {
        const starts = yield* startsOf(
          [
            { name: "shop", origin: "https://github.com/Acme-Co/Shop.git" },
            {
              name: "warehouse",
              origin: "git@github.com:acme/warehouse.git",
            },
            { name: "ledger", origin: "https://github.com/acme/ledger" },
          ],
          { project: "shop", alsoIn: ["warehouse"] },
        );
        expect(starts).toHaveLength(1);
        expect(starts[0]!["repositories"]).toEqual(["Acme-Co/Shop", "acme/warehouse"]);
      }),
    { timeout: 90_000 },
  );

  it.effect(
    "names none for a worker whose repositories aren't on GitHub",
    () =>
      Effect.gen(function* () {
        const starts = yield* startsOf(
          [
            { name: "shop", origin: "https://git.example.com/acme/shop.git" },
            {
              name: "warehouse",
              origin: "ssh://git@git.example.com/acme/warehouse.git",
            },
          ],
          { project: "shop", alsoIn: ["warehouse"] },
        );
        expect(starts).toHaveLength(1);
        expect(starts[0]).not.toHaveProperty("repositories");
      }),
    { timeout: 90_000 },
  );

  it.effect(
    "names none, rather than a list cut short, for a worker in nine",
    () =>
      Effect.gen(function* () {
        const repos = Array.from({ length: 9 }, (_, index) => ({
          name: `repo${index}`,
          origin: `https://github.com/acme/repo${index}.git`,
        }));
        const starts = yield* startsOf(repos, {
          project: "repo0",
          alsoIn: repos.slice(1).map((repo) => repo.name),
        });
        expect(starts).toHaveLength(1);
        expect(starts[0]).not.toHaveProperty("repositories");
      }),
    { timeout: 90_000 },
  );

  it.effect(
    "names none for a shared machine, which later workers bring other repositories to",
    () =>
      Effect.gen(function* () {
        const starts = yield* startsOf(
          [{ name: "shop", origin: "https://github.com/acme/shop.git" }],
          { project: "shop" },
          { shared: true, reason: "Small work." },
        );
        expect(starts).toHaveLength(1);
        expect(starts[0]).not.toHaveProperty("repositories");
      }),
    { timeout: 90_000 },
  );
});
