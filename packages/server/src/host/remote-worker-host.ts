import {
  CheckoutInUse,
  type Checkout,
  effectiveCheckout,
  GitError,
  type GitState,
  hostOf,
  type HostId,
  type HostUnavailable,
  InvalidState,
  NotFound,
  type TerminalId,
  type Project,
  type Thread,
  type ThreadId,
  ThreadNotFound,
  WorktreeDirty,
} from "@gram/contracts";
import type {
  HostAppToolsAnswer,
  HostAppToolsRequest,
  MachineComputeIncident,
  HostSessionOpen,
} from "@gram/contracts/host";
import {
  git,
  type GitStateRuntime,
  isInside,
  Proc,
  type ProcShape,
  type Worktrees,
} from "@gram/git";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { type EventHub, isThreadRemoved } from "../events/event-hub.ts";
import type { ThreadStore } from "../persistence/thread-store.ts";
import { AgentHosts } from "../runtime/agent-hosts.ts";
import { heldCheckoutPaths, usedCheckoutPaths } from "../runtime/create-in-checkout.ts";
import { agentHostOnMachine } from "../runtime/host-agent-sessions.ts";
import type { KeepSessions } from "../runtime/kept-session.ts";
import type { CheckoutServiceShape } from "../runtime/hooks.ts";
import type { TerminalGate } from "../terminal/gate.ts";
import { terminalsThroughHost } from "../terminal/host-terminals.ts";
import type { Terminals } from "../terminal/terminals.ts";
import { foregroundOf } from "../ports/pure.ts";
import {
  followingSessions,
  REATTACH_WITHIN_MS,
  STOPPED_REATTACH_MS,
} from "./following-sessions.ts";
import type { AttachmentsOnMachine } from "./carry-attachments.ts";
import type { HostConnection } from "./protocol.ts";
import { noAppToolsTunnel } from "./app-tools-tunnel.ts";
import type { RemoteHostsShape } from "./remote-hosts.ts";
import { redactUrlCredentials } from "./remote-url.ts";
import { repoOf, restoreOnMachine } from "./machine-restore.ts";
import { folderMadeAgain } from "./restored-folder.ts";
import { olderHost } from "./folders.ts";
import { recordedCloneIdentity } from "../git/recorded-clone.ts";
import { cloneFolderOf, cloneIdentityOf } from "./repos.ts";
import type { WorkerHost } from "./worker-host.ts";
import type { HostThreadPlaces } from "./thread-places.ts";
import { CLONE_DEPTH, ownThreadFolder, plausibleFolder } from "./thread-folder.ts";
import { cutHostText } from "./stop.ts";

const checkedPlaces = (machine: Machine, places: HostThreadPlaces): HostThreadPlaces => ({
  ...places,
  make: (threadId, files, options) =>
    places
      .make(threadId, files, options)
      .pipe(
        Effect.flatMap((made) =>
          ownThreadFolder(made.path, threadId)
            ? Effect.succeed(made)
            : (options?.keep === true ? Effect.void : places.remove(threadId)).pipe(
                Effect.andThen(
                  Effect.fail(new InvalidState({ message: implausible(machine, made.path) })),
                ),
              ),
        ),
      ),
});

const implausible = (machine: Machine, path: string) =>
  `${machine.name} answered with ${cutHostText(path, 512)} for the thread's folder, which isn't one Gram uses, so the thread isn't placed there.`;

/** A joined machine as its worker host is named and reached. */
export interface Machine {
  readonly id: HostId;
  readonly name: string;
  /** The tailnet address it dialled, where its sessions reach their app tools; absent offline. */
  readonly origin?: () => string | undefined;
  /** Why its sessions can't reach their app tools while `origin` is absent, when it isn't offline. */
  readonly unreachable?: () => string | undefined;
  /** Asks the machine for its Claude Code sign-in again, after a start failed for it. */
  readonly recheckSignIn?: () => void;
  /**
   * Its connection now, failing while it is offline. Given, its sessions follow it across a
   * redial (`followingSessions`); without it, they end with the connection they opened on.
   */
  readonly connection?: Effect.Effect<HostConnection, HostUnavailable>;
  /** How long its sessions wait for it to dial in again, read at each wait. */
  readonly reattachMs?: () => number;
  /** How long its sessions wait for it while it is being replaced, or undefined (`RemoteHosts.moves`). */
  readonly moving?: () => number | undefined;
  readonly computeIncident?: (departed: HostConnection) => MachineComputeIncident | undefined;
  /** Runs a wait for it as one that wants it started (`StopMarks.wanting`). */
  readonly wanting?: <A, E>(wait: Effect.Effect<A, E>) => Effect.Effect<A, E>;
  /** Why a thread's session mustn't open there now, asked as it goes (`followingSessions`). */
  readonly admit?: (threadId: ThreadId) => string | undefined;
  /** The thread's folder `cwd` there was made again for a person (`folderMadeAgain`). */
  readonly madeAgain?: (thread: Thread, cwd: string, afresh: boolean) => Effect.Effect<void>;
  /**
   * Asked before a new worktree is made there; what it answers is told the folder once it is. A
   * folder made while the machine's resume runs has nothing to be put back (`openInNewFolders`).
   */
  readonly making?: () => (cwd: string) => void;
}

const offline = (machine: Machine) => `${machine.name} is offline.`;

const terminalBusyOn =
  (connection: HostConnection, shells: ReadonlyMap<TerminalId, number>) => (threadId: ThreadId) =>
    Effect.gen(function* () {
      const open = (yield* connection.terminals.list(threadId)).filter((t) => t.alive);
      if (connection.gone()) return undefined;
      if (open.length === 0) return false;
      const swept = yield* connection.scan.pipe(Effect.orElseSucceed(() => undefined));
      if (swept?.processes === undefined) return undefined;
      for (const { terminalId } of open) {
        const pid = shells.get(terminalId);
        if (pid === undefined) return undefined;
        if (foregroundOf(swept.processes, swept.children, pid) !== undefined) return true;
      }
      return false;
    });

const noTerminals = (machine: Machine): Terminals => ({
  open: () => Effect.fail(new InvalidState({ message: offline(machine) })),
  input: (terminalId) => Effect.fail(new NotFound({ entity: "terminal", id: terminalId })),
  resize: (terminalId) => Effect.fail(new NotFound({ entity: "terminal", id: terminalId })),
  close: () => Effect.void,
  list: () => Effect.succeed([]),
  subscribe: (terminalId) => Stream.fail(new NotFound({ entity: "terminal", id: terminalId })),
  snapshot: () => Effect.succeed([]),
});

const PRUNE_WAIT = "30 seconds";

const ownCheckouts = (thread: Thread, machine: Machine) =>
  [thread.checkout, ...(thread.extraCheckouts ?? [])].filter(
    (checkout) => hostOf(checkout) === machine.id,
  );

const onMachine = (threads: ReadonlyArray<Thread>, machine: Machine) =>
  threads.filter((thread) => hostOf(effectiveCheckout(thread)) === machine.id);

/**
 * The checkouts of the workers placed on `machine`, all of them worktrees made from the host's own
 * clone of the project's repository, which it finds by the project's `origin` here. The host's own
 * worktree code does the work, its refusals kept as this machine's checkouts give them: a dirty
 * worktree isn't removed without force, and an open one isn't taken twice. A checkout on the
 * machine records its id, so everything that reads it later goes back there.
 */
export const machineCheckouts = (
  machine: Machine,
  connection: HostConnection,
  deps: {
    readonly proc: ProcShape;
    readonly threads: Effect.Effect<ReadonlyArray<Thread>>;
    readonly projects: Effect.Effect<ReadonlyArray<Project>>;
  },
): CheckoutServiceShape => {
  const others = (thread: Thread | undefined) =>
    Effect.map(deps.threads, (threads) =>
      usedCheckoutPaths(onMachine(threads, machine).filter((t) => t.id !== thread?.id)),
    );

  const originOf = (projectRoot: string) =>
    git(projectRoot, ["config", "--get", "remote.origin.url"]).pipe(
      Effect.provideService(Proc, deps.proc),
      Effect.mapError((error) => new GitError({ message: redactUrlCredentials(error.message) })),
      Effect.flatMap((out) => {
        const url = out.stdout.trim();
        if (out.status === 0 && url !== "") {
          const filed = cloneFolderOf(url);
          return "error" in filed
            ? Effect.fail(new InvalidState({ message: filed.error }))
            : Effect.succeed(url);
        }
        return Effect.fail(
          new InvalidState({
            message: `A worker on ${machine.name} needs the project's origin remote, and ${projectRoot} has none.`,
          }),
        );
      }),
    );

  const refuseDirty = (checkout: Checkout) =>
    Effect.gen(function* () {
      if (checkout.kind !== "worktree") return;
      const state = yield* connection.git.local(checkout.path).pipe(
        Effect.mapError(
          () =>
            new GitError({
              message: `Couldn't read ${checkout.path} on ${machine.name}, so it isn't removed.`,
            }),
        ),
      );
      if (state.changedFiles > 0)
        return yield* new WorktreeDirty({ path: checkout.path, changedFiles: state.changedFiles });
    });

  return {
    prepare: (request, openCheckouts, projectRoot) =>
      Effect.gen(function* () {
        if (request.kind === "machineFolder") {
          const folders = connection.folders;
          if (folders === undefined)
            return yield* new InvalidState({ message: olderHost(machine) });
          const found = yield* folders.check(request.path);
          if (!plausibleFolder(found.path, 1))
            return yield* new InvalidState({ message: implausible(machine, found.path) });
          const checkout: Checkout = {
            kind: "main",
            path: found.path,
            hostId: machine.id,
            ...(found.branch === undefined ? {} : { branch: found.branch }),
          };
          return checkout;
        }
        if (request.kind === "existingWorktree")
          return yield* new InvalidState({
            message: `A worker on ${machine.name} works in a new worktree there.`,
          });
        const url = yield* originOf(projectRoot);
        yield* recordedCloneIdentity(yield* deps.projects, projectRoot, cloneIdentityOf(url));
        const { path: repoPath } = yield* connection.repos
          .ensure(url)
          .pipe(
            Effect.mapError((error) =>
              error.reason === "failed"
                ? new GitError({ message: redactUrlCredentials(error.message) })
                : new InvalidState({ message: error.message }),
            ),
          );
        if (!plausibleFolder(repoPath, CLONE_DEPTH))
          return yield* new InvalidState({ message: implausible(machine, repoPath) });
        if (request.kind === "current") {
          const state = yield* connection.git.local(repoPath).pipe(
            Effect.mapError(
              () =>
                new GitError({
                  message: `Couldn't read ${repoPath} on ${machine.name} after cloning it.`,
                }),
            ),
          );
          const cloneIdentity = cloneIdentityOf(url);
          const main: Checkout = {
            kind: "main",
            path: repoPath,
            hostId: machine.id,
            ...(state.branch === undefined ? {} : { branch: state.branch }),
            ...(cloneIdentity === undefined ? {} : { cloneIdentity }),
          };
          return main;
        }
        const made = machine.making?.();
        const created = yield* connection.worktrees
          .create({
            repoPath,
            branch: request.branch,
            ...(request.base === undefined ? {} : { base: request.base }),
            ...(request.fromOrigin === undefined ? {} : { fromOrigin: request.fromOrigin }),
            ...(request.untrusted === true ? { untrusted: true } : {}),
            openCheckouts,
          })
          .pipe(
            Effect.mapError((error) =>
              error.reason === "conflict"
                ? new CheckoutInUse({ path: repoPath, message: error.message })
                : error.reason === "invalidRequest"
                  ? new InvalidState({ message: error.message })
                  : new GitError({ message: redactUrlCredentials(error.message) }),
            ),
          );
        const branch = request.branch.trim();
        if (
          !plausibleFolder(created.checkout.path, CLONE_DEPTH) ||
          isInside(created.checkout.path, repoPath)
        )
          return yield* new InvalidState({ message: implausible(machine, created.checkout.path) });
        if (created.checkout.branch !== branch)
          return yield* new InvalidState({
            message: `${machine.name} made the worktree on another branch than the ${branch} Gram asked for, so it isn't used.`,
          });
        const cloneIdentity = cloneIdentityOf(url);
        const checkout: Checkout = {
          kind: created.checkout.kind,
          path: created.checkout.path,
          hostId: machine.id,
          branch,
          ...(created.checkout.base === undefined ? {} : { base: created.checkout.base }),
          repoRoot: repoPath,
          ...(cloneIdentity === undefined ? {} : { cloneIdentity }),
          ...(request.untrusted === true || created.checkout.untrusted === true
            ? { untrusted: true }
            : {}),
          ...(created.reused || created.checkout.worktreeSetup === undefined
            ? {}
            : {
                worktreeSetup: created.checkout.worktreeSetup,
              }),
        };
        if (!created.reused) yield* Effect.try(() => made?.(checkout.path)).pipe(Effect.ignore);
        return checkout;
      }),
    checkRelease: (thread, options) =>
      options.removeWorktree === undefined || options.removeWorktree?.force === true
        ? Effect.void
        : Effect.forEach(ownCheckouts(thread, machine), refuseDirty, {
            discard: true,
          }),
    release: (thread, options) =>
      Effect.gen(function* () {
        const removal = options.removeWorktree;
        const own = ownCheckouts(thread, machine);
        const prune = Effect.forEach(
          new Set(own.map(repoOf)),
          (repo) =>
            (connection.checkpoints?.prune(repo, thread.id) ?? Effect.void).pipe(
              Effect.timeout(PRUNE_WAIT),
              Effect.ignore,
            ),
          { discard: true },
        );
        if (removal === undefined) return yield* prune;
        const used = yield* others(thread);
        for (const [index, target] of own.entries()) {
          if (target.kind !== "worktree") continue;
          if (!removal.force) yield* refuseDirty(target);
          yield* connection.worktrees
            .remove({
              repoPath: repoOf(target),
              worktreeDir: target.path,
              force: removal.force,
              openCheckouts: used,
              ...(index === 0 && options.permissionRules !== undefined
                ? { mergeRules: options.permissionRules }
                : {}),
            })
            .pipe(
              Effect.mapError((error) =>
                error.dirty
                  ? new WorktreeDirty({ path: target.path, changedFiles: 0 })
                  : new GitError({ message: redactUrlCredentials(error.message) }),
              ),
            );
        }
        yield* prune;
      }),
    discard: (checkout) =>
      Effect.gen(function* () {
        if (checkout.kind !== "worktree" || checkout.worktreeSetup === undefined) return;
        const open = heldCheckoutPaths(onMachine(yield* deps.threads, machine));
        yield* connection.worktrees
          .remove({
            repoPath: repoOf(checkout),
            worktreeDir: checkout.path,
            force: false,
            openCheckouts: open,
          })
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("couldn't take back a prepared worktree").pipe(
                Effect.annotateLogs({
                  machine: machine.id,
                  path: checkout.path,
                  error: error.message,
                }),
              ),
            ),
          );
      }),
    present: (path) => connection.git.present(path),
    restore: (thread, fromPr, afresh) =>
      Effect.flatMap(others(thread), (openCheckouts) =>
        restoreOnMachine(machine, connection, { thread, fromPr, afresh, openCheckouts }),
      ),
  };
};

const machineWorktrees = (connection: HostConnection): Worktrees["Service"] => ({
  ...connection.worktrees,
  list: (repoPath, options) =>
    connection.worktrees.list(repoPath, { openCheckouts: options.openCheckouts }),
});

/**
 * A joined machine's git state as this machine takes it: its local git facts only. What GitHub or
 * this machine says (the origin's repository, PR badges, another worktree's PR, a missing folder)
 * is never the host's to say, so whatever a host sends of it is dropped here, at the boundary:
 * a host can't point a thread's PR lookup at another repository or PR.
 */
export const localTierOf = (state: GitState): GitState => {
  const {
    origin: _origin,
    pr: _pr,
    extraPrs: _extraPrs,
    prElsewhere: _prElsewhere,
    missingPrs: _missingPrs,
    workElsewhere: _workElsewhere,
    missing: _missing,
    ...local
  } = state;
  return local;
};

const machineGit = (connection: HostConnection): GitStateRuntime["Service"] => ({
  local: (cwd) => Effect.map(connection.git.local(cwd), localTierOf),
  present: connection.git.present,
  snapshot: (cwd, options) =>
    options.local === undefined
      ? Effect.map(connection.git.local(cwd), localTierOf)
      : Effect.succeed(localTierOf(options.local)),
  watch: (paths, options) =>
    connection.git.watch(paths, options).pipe(
      Stream.map((change) => ({ ...change, state: localTierOf(change.state) })),
      Stream.catch(() => Stream.empty),
    ),
});

/**
 * Another machine's worker host, over its connection: the workers placed there, their checkouts,
 * worktrees, git state, files, terminals and port scan. Unlike this machine's host process, nothing
 * falls back to running here: what is on that machine stays there, and while it is offline its
 * calls fail, its folders read as there, and its sessions don't start.
 *
 * Its shells don't count among this machine's process roots, since their process ids are that
 * machine's; their port chips come later. Whether one runs a command is read from that machine's
 * own scan (`terminalBusyOn`).
 */
export interface MachineDeps {
  readonly store: ThreadStore["Service"];
  readonly hub: EventHub["Service"];
  readonly agents: AgentHosts["Service"];
  readonly proc: ProcShape;
  readonly gate?: TerminalGate["Service"] | undefined;
  /**
   * The one folder a send's attachments are carried to the machine from (`carryAttachments`):
   * set on a server with no local user, where any other path is the server's own file.
   */
  readonly carriedFrom?: string | undefined;
  /**
   * Answers a session's app-tool call carried over a machine's own connection
   * (`app-tools-tunnel`), for a machine that reaches no address of this Gram's: one a hosted
   * server relays (`PairedMachine.via`). Absent: such a machine's sessions get no app tools.
   */
  readonly appTools?: (
    machine: HostId,
    request: HostAppToolsRequest,
  ) => Effect.Effect<Omit<HostAppToolsAnswer, "id">>;
  /** The sessions left running on joined machines across this Gram's restart, when it keeps any. */
  readonly kept?: KeepSessions | undefined;
}

export const machineWorkerHost = (
  machine: Machine,
  connection: HostConnection,
  { store, hub, agents, proc, gate, carriedFrom, kept }: MachineDeps,
): Effect.Effect<WorkerHost, never, Scope.Scope> =>
  Effect.gen(function* () {
    const threads = store.listThreads.pipe(Effect.orElseSucceed((): ReadonlyArray<Thread> => []));
    const projects = store.listProjects.pipe(
      Effect.orElseSucceed((): ReadonlyArray<Project> => []),
    );
    const shells = new Map<TerminalId, number>();
    const terminals = yield* terminalsThroughHost(
      connection.terminals,
      connection.gone,
      noTerminals(machine),
      {
        ...(gate === undefined ? {} : { held: gate.held }),
        roots: {
          add: (_threadId, pid, terminalId) => void shells.set(terminalId, pid),
          remove: (pid) => {
            for (const [terminalId, known] of shells) if (known === pid) shells.delete(terminalId);
          },
        },
        threadFolder: (threadId: ThreadId) =>
          store.getThread(threadId).pipe(
            Effect.flatMap((thread) => {
              const checkout = effectiveCheckout(thread);
              return hostOf(checkout) === machine.id
                ? Effect.succeed(checkout.path)
                : Effect.fail(new ThreadNotFound({ threadId }));
            }),
          ),
        defaultFolder: Effect.succeed(undefined),
        settingsShell: Effect.succeed(undefined),
        path: Effect.succeed(""),
        hostSettings: true,
        closedThreads: hub
          .internalEvents(isThreadRemoved, `terminal cleanup on ${machine.id}`)
          .pipe(Stream.map((event) => event.threadId)),
      },
    );
    const attachments = connection.attachments;
    if (attachments !== undefined) {
      yield* hub.internalEvents(isThreadRemoved, `attachment cleanup on ${machine.id}`).pipe(
        Stream.runForEach((event) => attachments.remove(event.threadId)),
        Effect.forkScoped,
      );
    }
    const wrapped = new WeakMap<object, ReturnType<typeof agentHostOnMachine>>();
    const sessions =
      machine.connection === undefined
        ? connection.sessions
        : followingSessions(machine.connection, {
            ...(machine.reattachMs === undefined ? {} : { reattachMs: machine.reattachMs }),
            ...(machine.moving === undefined ? {} : { moving: machine.moving }),
            ...(machine.computeIncident === undefined
              ? {}
              : { computeIncident: machine.computeIncident }),
            ...(machine.wanting === undefined ? {} : { wanting: machine.wanting }),
            ...(machine.admit === undefined
              ? {}
              : {
                  admit: (request: HostSessionOpen) =>
                    machine.admit?.(request.sideOf ?? request.threadId),
                }),
          });
    return {
      id: machine.id,
      sessions: AgentHosts.of({
        get: (kind) =>
          Effect.map(agents.get(kind), (agent) => {
            const known = wrapped.get(agent);
            if (known !== undefined) return known;
            const through = agentHostOnMachine(
              sessions,
              connection.gone,
              agent,
              machine.name,
              machine.origin ?? (() => undefined),
              machine.recheckSignIn,
              currentAttachments(machine, connection),
              carriedFrom,
              machine.unreachable,
              machine.connection === undefined ? undefined : { dialed: machine.connection },
              kept === undefined ||
                machine.connection === undefined ||
                connection.sessions.retarget === undefined
                ? undefined
                : { ...kept, machine: machine.id },
            );
            wrapped.set(agent, through);
            return through;
          }),
      }),
      checkouts: machineCheckouts(machine, connection, { proc, threads, projects }),
      worktrees: machineWorktrees(connection),
      git: machineGit(connection),
      files: connection.files,
      folders: connection.folders,
      terminals,
      ports: { scan: connection.scan, terminalBusy: terminalBusyOn(connection, shells) },
      process: connection.hello,
      jobs: connection.jobs,
      name: machine.name,
      reads: connection.reads,
      attachments: connection.attachments,
      threadPlaces:
        connection.threadPlaces === undefined
          ? undefined
          : checkedPlaces(machine, connection.threadPlaces),
      identify: connection.repos.identify,
      shared: connection.shared,
      loopback: connection.loopback,
      openPorts: connection.openPorts,
      checkpoints: connection.checkpoints,
    };
  });

const currentAttachments =
  (machine: Machine, opened: HostConnection): AttachmentsOnMachine =>
  () =>
    (machine.connection ?? Effect.succeed(opened)).pipe(
      Effect.mapError(() => `${machine.name} is offline`),
      Effect.flatMap((connection) =>
        connection.attachments === undefined
          ? Effect.fail(
              `gram-host on ${machine.name} is older than this Gram; update it (Settings → Machines, or rerun its install command there)`,
            )
          : Effect.succeed(connection.attachments),
      ),
    );

const TUNNEL_ADDRESS = /^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/;

export const appToolsTunnel = (
  id: HostId,
  connection: HostConnection,
  deps: Pick<MachineDeps, "appTools">,
) =>
  Effect.gen(function* () {
    const tunnel = connection.appTools;
    const answer = deps.appTools;
    if (tunnel === undefined || answer === undefined) return undefined;
    const opened = yield* tunnel.open.pipe(Effect.timeout("10 seconds"), Effect.option);
    if (opened._tag === "None" || !TUNNEL_ADDRESS.test(opened.value.url)) return undefined;
    const calls = yield* FiberMap.make<string>();
    yield* tunnel.requests.pipe(
      Stream.runForEach((request) =>
        request.cancel === true
          ? FiberMap.remove(calls, request.id)
          : FiberMap.run(
              calls,
              request.id,
              answer(id, request).pipe(
                Effect.flatMap((answered) => tunnel.answer({ id: request.id, ...answered })),
                Effect.ignore,
              ),
            ).pipe(Effect.asVoid),
      ),
      Effect.ignore,
      Effect.forkScoped,
    );
    return opened.value.url;
  });

/**
 * The worker hosts of the machines joined to this Gram, each built once per connection: a machine
 * that dials in again gets a new one, and the old one's terminals and watches close, as they do
 * once its connection ends. A host is only good while its connection lasts, so callers look one up
 * for each piece of work rather than keep it. A machine
 * that isn't joined, confirmed and dialled in now is `HostUnavailable`.
 */
export const machineHosts = (
  remote: RemoteHostsShape,
  deps: MachineDeps,
): Effect.Effect<(id: HostId) => Effect.Effect<WorkerHost, HostUnavailable>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const root = yield* Effect.scope;
    const built = new Map<
      HostId,
      {
        readonly connection: HostConnection;
        readonly host: WorkerHost;
        readonly scope: Scope.Closeable;
      }
    >();
    const lock = yield* Semaphore.make(1);
    const tunnels = new WeakMap<HostConnection, Deferred.Deferred<string | undefined>>();
    const tunnelOf = (id: HostId, connection: HostConnection) =>
      Effect.suspend(() => {
        const kept = tunnels.get(connection);
        if (kept !== undefined) return Deferred.await(kept);
        const made = Deferred.makeUnsafe<string | undefined>();
        tunnels.set(connection, made);
        return Effect.gen(function* () {
          const scope = yield* Scope.fork(root);
          const url = yield* appToolsTunnel(id, connection, deps).pipe(
            Scope.provide(scope),
            Effect.catchCause(() => Effect.succeed(undefined)),
            Effect.onInterrupt(() =>
              Effect.andThen(
                Effect.sync(() => {
                  if (tunnels.get(connection) === made) tunnels.delete(connection);
                  Deferred.doneUnsafe(made, Exit.succeed(undefined));
                }),
                Scope.close(scope, Exit.void),
              ),
            ),
          );
          Deferred.doneUnsafe(made, Exit.succeed(url));
          yield* Effect.forkIn(
            Effect.gen(function* () {
              while (!connection.gone()) yield* Effect.sleep("2 seconds");
              yield* Scope.close(scope, Exit.void);
            }),
            root,
          );
          return url;
        });
      });
    const relayedOnline = Effect.suspend(() =>
      Effect.forEach(
        remote
          .list()
          .filter((machine) => machine.via !== undefined && machine.onlineSince !== undefined),
        (machine) =>
          remote.connection(machine.id).pipe(
            Effect.option,
            Effect.flatMap((connection) =>
              connection._tag === "Some" ? tunnelOf(machine.id, connection.value) : Effect.void,
            ),
          ),
        { concurrency: "unbounded", discard: true },
      ),
    );
    if (deps.appTools !== undefined) {
      const changes = yield* Queue.sliding<void>(1);
      const unwatch = remote.watch(() => Queue.offerUnsafe(changes, undefined));
      yield* Effect.addFinalizer(() => Effect.sync(unwatch));
      yield* Queue.take(changes).pipe(
        Effect.andThen(relayedOnline),
        Effect.catchCause(() => Effect.void),
        Effect.forever,
        Effect.forkScoped,
      );
      Queue.offerUnsafe(changes, undefined);
    }
    return (id) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const connection = yield* remote.connection(id);
          const kept = built.get(id);
          if (kept?.connection === connection) return kept.host;
          if (kept !== undefined) {
            built.delete(id);
            yield* Scope.close(kept.scope, Exit.void);
          }
          const scope = yield* Scope.fork(root);
          const relayed = remote.machines.get(id)?.via !== undefined;
          const tunnel = relayed ? yield* tunnelOf(id, connection) : undefined;
          const machine = {
            id,
            name: remote.machines.get(id)?.name ?? id,
            origin: () => (relayed ? tunnel : remote.origin(id)),
            unreachable: () =>
              relayed && tunnel === undefined && !connection.gone()
                ? noAppToolsTunnel(remote.machines.get(id)?.name ?? id)
                : undefined,
            recheckSignIn: () => void remote.checkSignIn(id),
            connection: remote.connection(id),
            reattachMs: () =>
              remote.stops.recently(id) ? STOPPED_REATTACH_MS : REATTACH_WITHIN_MS,
            moving: () => remote.moves.of(id),
            computeIncident: (departed: HostConnection) => remote.computeIncidentOf?.(id, departed),
            wanting: <A, E>(wait: Effect.Effect<A, E>) => remote.stops.wanting(id, wait),
            admit: (threadId: ThreadId) =>
              remote.stops.blocked(id, threadId) ??
              (remote.stops.resuming(id) && !remote.stops.isThreadBack(id, threadId)
                ? "That machine's threads are being put back."
                : undefined),
            madeAgain: (thread: Thread, cwd: string, afresh: boolean) =>
              folderMadeAgain(remote.stops, id, thread, { cwd, afresh }, connection.git.present),
            making: () => {
              const generation = remote.stops.generation(id);
              return (cwd: string) => remote.stops.folderDone(id, cwd, generation);
            },
          };
          const host = yield* machineWorkerHost(machine, connection, deps).pipe(
            Scope.provide(scope),
          );
          built.set(id, { connection, host, scope });
          yield* Effect.forkIn(
            Effect.gen(function* () {
              while (!connection.gone()) yield* Effect.sleep("2 seconds");
              if (built.get(id)?.connection === connection) built.delete(id);
              yield* Scope.close(scope, Exit.void);
            }),
            root,
          );
          return host;
        }),
      );
  });
