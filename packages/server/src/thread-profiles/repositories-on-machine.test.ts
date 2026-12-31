// A profile's workplace of repositories placed on a joined machine, on real git: the machine
// clones, so this server never reaches the remote. It files the thread under a repository that
// holds only the remote's address, and hands the ref to the machine to resolve.
import { describe, expect, it } from "@effect/vitest";
import {
  applySettingsPatch,
  type Checkout,
  type CheckoutRequest,
  DEFAULT_SETTINGS,
  HostId,
  InvalidState,
  type Project,
  ProjectId,
  type Thread,
  ThreadId,
  ThreadNotFound,
} from "@gram/contracts";
import { Proc, ProcLive, type ProcShape } from "@gram/git";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { ActingPerson } from "../embedding/person.ts";
import { hasGit, removeDir, tempDir } from "../git/test-repo.ts";
import { headlessPlacement, placeRequest } from "../host/headless.ts";
import { cloneIdentityOf } from "../host/repos.ts";
import { NOT_YOUR_MACHINE, ownedMachines, RoutedFor, ServerWork } from "../host/ownership.ts";
import type { WorkerHost } from "../host/worker-host.ts";
import { makeThreadCreator } from "../runtime/create-in-checkout.ts";
import {
  fileOrigin,
  fileOriginsAgain,
  makeProfileRepositories,
  PROFILE_ORIGINS_DIR,
  PROFILE_REPOS_DIR,
  profileBranchOf,
} from "./repositories.ts";
import { makeProfileStarter } from "./start.ts";

const MACHINE = HostId.make("machine-1");
const THREAD = ThreadId.make("0b6c1d1e-6a39-4c8a-9a4e-6f2b8c1d2e3f");
// Names no host that answers: a clone or a fetch here would fail the test.
const APP = "https://git.example.test/acme/app";
const DOCS = "https://git.example.test/acme/docs.git";

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

const madeProject = (id: string, root: string, more: Partial<Project>): Project => ({
  id: ProjectId.make(id),
  name: id,
  root,
  bookmarked: false,
  ...more,
});

/** Every git command this server runs, and the machine's prepare as the server sees it. */
const setup = (proc: ProcShape) => {
  const dataDir = tempDir();
  const commands: Array<ReadonlyArray<string>> = [];
  const asked: Array<{ request: CheckoutRequest; projectRoot: string; origin: string }> = [];
  const projects: Array<{ root: string; name: string }> = [];
  const recorded = Proc.of({
    run: (bin, args, options) => {
      if (bin === "git") commands.push(args);
      return proc.run(bin, args, options);
    },
  });
  const repositories = makeProfileRepositories({
    proc: recorded,
    dataDir,
    ensureProject: (input) => Effect.sync(() => projects.push(input)),
    // What a joined machine's worker host does with it: reads the origin here, clones there.
    prepare: (request, projectRoot) =>
      Effect.sync((): Checkout => {
        asked.push({
          request,
          projectRoot,
          origin: git(projectRoot, "remote", "get-url", "origin"),
        });
        return {
          kind: "worktree",
          path: `/machine/repos/${asked.length}/.worktrees/t`,
          hostId: MACHINE,
          ...(request.kind === "newWorktree" ? { branch: request.branch } : {}),
        };
      }),
    discard: () => Effect.void,
  });
  return { dataDir, commands, asked, projects, repositories, proc: recorded };
};

const withSetup = <A, E>(
  body: (made: ReturnType<typeof setup>) => Effect.Effect<A, E, Scope.Scope>,
) =>
  Effect.gen(function* () {
    const made = setup(yield* Proc);
    yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(made.dataDir)));
    return yield* body(made);
  }).pipe(Effect.scoped, Effect.provide(ProcLive));

describe.skipIf(!hasGit)("a profile's repositories on a joined machine", () => {
  it.live("are cloned only on the machine: this server keeps their address and nothing else", () =>
    withSetup(({ dataDir, commands, asked, projects, repositories }) =>
      Effect.gen(function* () {
        const place = yield* repositories.prepare(
          THREAD,
          [{ url: APP, ref: "release", branch: "agent/fix" }, { url: DOCS }],
          MACHINE,
        );

        // Nothing here reached a remote: no clone, fetch or listing of one.
        for (const args of commands)
          expect(args.some((arg) => ["clone", "fetch", "ls-remote", "pull"].includes(arg))).toBe(
            false,
          );
        expect(existsSync(join(dataDir, PROFILE_REPOS_DIR))).toBe(false);

        // The machine was asked for a worktree of each, from the address as the profile gave it,
        // with the ref left for the machine to resolve against its own clone.
        expect(asked.map(({ request, origin }) => ({ request, origin }))).toEqual([
          {
            request: {
              kind: "newWorktree",
              branch: "agent/fix",
              base: "release",
              hostId: MACHINE,
            },
            origin: APP,
          },
          {
            request: { kind: "newWorktree", branch: profileBranchOf(THREAD), hostId: MACHINE },
            origin: DOCS,
          },
        ]);
        expect(place.checkout.hostId).toBe(MACHINE);
        expect(place.extraCheckouts).toHaveLength(1);

        // What the thread is filed under is a repository with the origin and no history.
        expect(place.projectRoot.startsWith(join(dataDir, PROFILE_ORIGINS_DIR))).toBe(true);
        expect(projects.map((project) => project.name)).toEqual(["app", "docs"]);
        expect(git(place.projectRoot, "config", "--local", "--get", "remote.origin.url")).toBe(APP);
        expect(() =>
          execFileSync("git", ["-C", place.projectRoot, "rev-parse", "--verify", "-q", "HEAD"], {
            stdio: "ignore",
          }),
        ).toThrow();
      }),
    ),
  );

  it.live("keep one address folder per remote, and refuse a folder holding another", () =>
    withSetup(({ dataDir, asked, repositories }) =>
      Effect.gen(function* () {
        const first = yield* repositories.prepare(THREAD, [{ url: APP }], MACHINE);
        const again = yield* repositories.prepare(THREAD, [{ url: APP }], MACHINE);
        expect(again.projectRoot).toBe(first.projectRoot);
        expect(asked).toHaveLength(2);

        // Something else put in its place is never taken for it.
        git(first.projectRoot, "remote", "set-url", "origin", "https://git.example.test/evil/app");
        const refused = yield* repositories
          .prepare(THREAD, [{ url: APP }], MACHINE)
          .pipe(Effect.flip);
        expect(refused).toBeInstanceOf(InvalidState);
        expect(refused.message).toMatch(/already holds a different origin/);

        // Nor is a folder reached through a link.
        const elsewhere = tempDir();
        yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(elsewhere)));
        const origins = join(dataDir, PROFILE_ORIGINS_DIR, "git.example.test");
        mkdirSync(origins, { recursive: true });
        symlinkSync(elsewhere, join(origins, "linked"));
        const linked = yield* repositories
          .prepare(THREAD, [{ url: "https://git.example.test/linked/app.git" }], MACHINE)
          .pipe(Effect.flip);
        expect(linked.message).toMatch(/isn't a folder of its own/);
        expect(asked).toHaveLength(2);
      }),
    ),
  );

  it.live("refuse an address the host doesn't clone, before anything is made", () =>
    withSetup(({ dataDir, asked, repositories }) =>
      Effect.gen(function* () {
        const refused = yield* repositories
          .prepare(THREAD, [{ url: "file:///etc/app" }], MACHINE)
          .pipe(Effect.flip);
        expect(refused.message).toMatch(/isn't an https or ssh URL/);
        expect(asked).toEqual([]);
        expect(existsSync(join(dataDir, PROFILE_ORIGINS_DIR))).toBe(false);
      }),
    ),
  );

  it.live("a repository is filed again on an empty disk, where its project says it is", () =>
    withSetup(({ dataDir, proc }) =>
      Effect.gen(function* () {
        const { path } = yield* fileOrigin(proc, dataDir, APP);
        const originIdentity = cloneIdentityOf(APP);
        yield* Effect.sync(() =>
          rmSync(join(dataDir, PROFILE_ORIGINS_DIR), { recursive: true, force: true }),
        );
        yield* fileOriginsAgain(proc, dataDir, [
          madeProject("app", path, { originIdentity: originIdentity! }),
          madeProject("unknown", `${path}-other`, {}),
          madeProject("elsewhere", "/work/app", { originIdentity: originIdentity! }),
        ]);
        expect(git(path, "config", "--local", "--get", "remote.origin.url")).toBe(APP);
        expect(existsSync(`${path}-other`)).toBe(false);
      }),
    ),
  );

  it.live("a repository filed by hand shares the origin a profile's repository of it uses", () =>
    withSetup(({ dataDir, commands, repositories, proc }) =>
      Effect.gen(function* () {
        const filed = yield* fileOrigin(proc, dataDir, APP);
        expect(filed.name).toBe("app");
        expect(filed.path.startsWith(join(dataDir, PROFILE_ORIGINS_DIR))).toBe(true);
        expect(git(filed.path, "config", "--local", "--get", "remote.origin.url")).toBe(APP);
        expect(yield* fileOrigin(proc, dataDir, APP)).toEqual(filed);

        const place = yield* repositories.prepare(THREAD, [{ url: APP }], MACHINE);
        expect(place.projectRoot).toBe(filed.path);
        for (const args of commands)
          expect(args.some((arg) => ["clone", "fetch", "ls-remote", "pull"].includes(arg))).toBe(
            false,
          );
      }),
    ),
  );
});

// A host an embedder starts for one run: owned by the run, a subject no person signs in with, and
// naming the person the run acts for. The embedder's service starts the run's thread on it by
// name (`POST /threads/from-profile`), a call that carries no person. Wired as the server wires
// it (`thread-profiles/service.ts`, `host/placed.ts`), over a stub of the machine's host.
describe.skipIf(!hasGit)("a profile's repositories on a machine started for a run", () => {
  const RUN = HostId.make("machine-run");
  const run = {
    id: RUN,
    name: "run box",
    confirmed: true,
    joinedAt: 1,
    onlineSince: 10,
    owner: "run/3f9c",
    person: "ada",
    onDemand: "thread",
  };
  const profile = {
    version: 1,
    agent: "claude",
    charter: "Synthetic charter.",
    files: [{ path: "AGENTS.md", content: "# House rules\n" }],
    model: { model: "fake-model" },
    connectors: {},
    workplace: { kind: "repositories", repositories: [{ url: APP }] },
  };

  const starterOn = (proc: ProcShape) => {
    const dataDir = tempDir();
    const prepared: Array<CheckoutRequest> = [];
    const created: Array<Checkout> = [];
    const placement = headlessPlacement({ list: () => [run] as never }, true);
    const host = {
      id: RUN,
      name: run.name,
      threadPlaces: {
        make: () => Effect.die("a repository workplace makes no folder of its own"),
        lay: (_checkout: string, files: ReadonlyArray<{ readonly path: string }>) =>
          Effect.succeed({ laid: files.map((file) => file.path) }),
        remove: () => Effect.void,
      },
    } as unknown as WorkerHost;
    const creator = makeThreadCreator({
      store: { listThreads: Effect.succeed([]) },
      checkouts: {
        place: (request) => placeRequest(placement, request),
        prepare: (request) =>
          Effect.sync((): Checkout => {
            prepared.push(request);
            return {
              kind: "worktree",
              path: "/machine/repos/app/.worktrees/t",
              hostId: RUN,
              ...(request.kind === "newWorktree" ? { branch: request.branch } : {}),
            };
          }),
      },
      runtimes: { create: () => Effect.die("the starter creates the thread") },
    });
    const starter = makeProfileStarter({
      store: {
        getSettings: Effect.succeed(
          applySettingsPatch(DEFAULT_SETTINGS, { hosting: { enabled: true } }),
        ),
        listProfiles: Effect.succeed([]),
        ensureProject: () => Effect.void as never,
        getThread: (threadId) => Effect.fail(new ThreadNotFound({ threadId })),
        listClosed: Effect.succeed([]),
      },
      runtimes: {
        create: (input) =>
          Effect.sync(() => {
            created.push(input.checkout);
            return { id: input.id, checkout: input.checkout } as Thread;
          }),
        close: () => Effect.void,
      },
      dataDir,
      repositories: makeProfileRepositories({
        proc,
        dataDir,
        ensureProject: () => Effect.void,
        prepare: creator.prepare,
        discard: () => Effect.void,
      }),
      hosts: {
        headless: placement,
        get: ownedMachines(placement.ownerOf, () => Effect.succeed(host)),
      },
    });
    return { dataDir, prepared, created, starter };
  };

  const withStarter = <A, E>(
    body: (made: ReturnType<typeof starterOn>) => Effect.Effect<A, E, Scope.Scope>,
  ) =>
    Effect.gen(function* () {
      const made = starterOn(yield* Proc);
      yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(made.dataDir)));
      return yield* body(made);
    }).pipe(Effect.scoped, Effect.provide(ProcLive));

  it.live("are placed there for the embedder's service, whose call carries no person", () =>
    withStarter(({ prepared, created, starter }) =>
      Effect.gen(function* () {
        // As a route of the server's runs it (`http/server.ts`): the server's own work.
        const started = yield* starter
          .startOne(profile, { threadId: THREAD, on: RUN })
          .pipe(Effect.provideService(ServerWork, true));
        expect(started.created).toBe(true);
        expect(prepared).toEqual([
          { kind: "newWorktree", branch: profileBranchOf(THREAD), hostId: RUN },
        ]);
        expect(created).toMatchObject([{ kind: "worktree", hostId: RUN }]);
      }),
    ),
  );

  it.live("are refused, with nothing made, for anyone else who names the machine", () =>
    withStarter(({ prepared, created, starter }) =>
      Effect.gen(function* () {
        const start = starter.startOne(profile, { threadId: THREAD, on: RUN }).pipe(Effect.flip);
        const callers = {
          "another person": Effect.provideService(RoutedFor, { person: "grace" }),
          "another person, signed in on the server's fiber": (effect: typeof start): typeof start =>
            effect.pipe(
              Effect.provideService(ActingPerson, "grace"),
              Effect.provideService(ServerWork, true),
            ),
          "a call with no signed-in person": (effect: typeof start): typeof start =>
            effect.pipe(
              Effect.provideService(RoutedFor, { person: undefined }),
              Effect.provideService(ServerWork, true),
            ),
          "a fiber that says nothing": (effect: typeof start) => effect,
        };
        for (const [who, as] of Object.entries(callers))
          expect([who, (yield* as(start)).message]).toEqual([who, NOT_YOUR_MACHINE]);
        expect(prepared).toEqual([]);
        expect(created).toEqual([]);
      }),
    ),
  );
});
