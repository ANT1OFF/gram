import { createHmac, type KeyObject, randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  errnoCode,
  type HostedDiscovery,
  type HostedMachine,
  type HostedRepositoryReach,
} from "@gram/contracts";
import type { HostedSiteAgent, HostedSiteAgentLogin } from "@gram/contracts/desktop-bridge";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { rename } from "node:fs/promises";
import type { AppHost } from "./app-use.ts";
import type { AskAnswer, AskRequest } from "./gate.ts";
import { type GrantLedger, makeGrantLedger, type TurnGrantFor } from "./grants.ts";
import type {
  DeviceActivity,
  Done,
  HostedDeviceState,
  LendChoice,
  LendingUnavailable,
  Presence,
  ResumeShown,
  ThreadFetched,
  ThreadMoved,
  ThreadSettled,
  WorkMessaged,
  WorkSent,
  WorkToSend,
  WorkWait,
  WorkWaited,
} from "./hosted-device-state.ts";
import { checkLendable, type LendBounds } from "./folders.ts";
import {
  discoverHosted,
  type Fetch,
  exportHostedThread,
  importHostedThread,
  settleHostedThread,
  listHostedWorkspaces,
  messageHostedThread,
  startHostedThread,
  checkHostedRepositories,
  hostedMachine,
  stopHostedThread,
  waitHostedThread,
  signInHosted,
  type TokenKeeper,
} from "./hosted.ts";
import { forgetHostedDevice, registerHostedDevice } from "./hosted-registration.ts";
import { hostedSiteSignIn, type SiteSignIn, signOutOfSite } from "./hosted-site-sign-in.ts";
import type { AgyRead } from "./agent-login-read.ts";
import { hostedAccount } from "./hosted-account.ts";
import {
  type AgentLoginConfirmed,
  type AgentLoginFacts,
  importAgentLogin,
  type SiteFetch,
} from "./agent-login.ts";
import { folderId, markTaker } from "./hosted-device-parts.ts";
import {
  type KeptFolder,
  type Lent,
  isSameFolder,
  lentAppsOf,
  lentNowOf,
  listedOf,
  type Retained,
  type SavedServer,
  savedOf,
  savedWithSidebar,
  type Server,
  signedInAfresh,
  viewOf,
} from "./hosted-device-records.ts";
import { signInKeeper } from "./sign-in-keeper.ts";
import { machineMarkFor, parseSignIn, type StoredSignIn } from "./stored-sign-in.ts";
import {
  type HostedWorkerMachines,
  hostedWorkerMachines,
  NOT_SIGNED_IN,
} from "./hosted-worker-machines.ts";
import { type HostedCompanions, hostedCompanions } from "./hosted-companion.ts";
import { type AsksDecisions, asksDecisions, type HostedAsks, hostedAsks } from "./hosted-asks.ts";
import {
  deviceIdOf,
  devicePrivateKeyFrom,
  devicePublicKeyText,
  generateDeviceKey,
} from "./keys.ts";
import { type Connect, makeServerLending } from "./lending.ts";
import { makeAskLimits } from "./limits.ts";
import { type DeviceLog, type DeviceLogEntry, openDeviceLog, readDeviceLog } from "./log.ts";
import {
  type DeviceSettings,
  deviceSettingsFit,
  EMPTY_DEVICE_SETTINGS,
  readDeviceSettings,
  writeDeviceSettings,
} from "./settings.ts";

/**
 * This machine as a personal device, whole: the servers the person signed in to, the workspaces
 * they lent it to, and a connection for each while they are at it. It holds every decision's
 * effect, and makes none: signing in to a new server, lending, resuming and lifting a pause are
 * called only from windows the main process owns, once the person has chosen. The local window
 * may read its state, open those windows, and stop lending, which only takes authority away.
 */

/** The operating system's keychain, through the app's key vault. */
export interface DeviceSecrets {
  /**
   * Whether secrets are kept by a real keyring, asked once the app is ready. Without one, a
   * sign-in lasts for the session and lending is unavailable.
   */
  readonly strong: () => Promise<boolean>;
  readonly get: (name: string) => Promise<string | undefined>;
  readonly set: (name: string, value: string) => Promise<void>;
  readonly remove: (name: string) => Promise<void>;
}

export interface HostedDeviceOptions {
  /** Where the lending settings and the log are kept: the app's own data folder. */
  readonly dataDir: string;
  readonly secrets: DeviceSecrets;
  readonly fetch: Fetch;
  readonly openBrowser: (url: string) => Promise<void>;
  /**
   * Asks the person, in a window the main process owns, to accept a server they haven't signed
   * in to before. Shown with the origin in its ASCII form and the server's own name as its word.
   */
  readonly confirmServer: (server: {
    readonly origin: string;
    readonly name: string;
  }) => Promise<boolean>;
  readonly ask: (request: AskRequest, withdrawn: AbortSignal) => Promise<AskAnswer>;
  readonly presence: Presence;
  readonly bounds: LendBounds;
  /** The environment commands get, filtered, and the values to redact from their output. */
  readonly environment: () => {
    readonly env: Readonly<Record<string, string>>;
    readonly secrets: ReadonlyArray<string>;
  };
  /** What drives the apps the person lends, and which those are. Left out, none can be lent. */
  readonly apps?: AppHost;
  readonly machineName: string;
  readonly platform: "darwin" | "linux" | "win32";
  /** The wall clock. */
  readonly now: () => number;
  /** A clock that only goes forward. */
  readonly elapsed: () => number;
  readonly connect?: Connect;
  /** Something changed that the windows show. */
  readonly changed?: () => void;
  /**
   * Aborted when the app quits, or the device is no longer wanted, while it is still being made:
   * no more servers are restored, and each sign-in restored so far settles
   * (`TokenKeeper.settle`), so a renewal its restore started keeps the refresh token it rotates.
   */
  readonly stopping?: AbortSignal;
}

export * from "./hosted-device-state.ts";

export interface HostedDevice
  extends HostedWorkerMachines, HostedAsks, HostedCompanions, AsksDecisions {
  readonly state: () => HostedDeviceState;
  /** Reads the local log again: at most `most` lines, newest first. */
  readonly activity: (most: number) => Promise<DeviceActivity>;
  /** Finds the server, asks the person to accept a new one, and signs in in the browser. */
  readonly signIn: (typed: string, signal?: AbortSignal) => Promise<Done>;
  /**
   * Signs out of `origin` here. Not ok when the server didn't confirm it ended the sessions its
   * site's windows held (`signOutOfSite`): signed out here all the same, and `why` says so.
   */
  readonly signOut: (origin: string) => Promise<Done>;
  /** Lists a server's workspaces again. */
  readonly refresh: (origin: string) => Promise<Done>;
  /** Shows a server's workspaces in the sidebar or stops, and keeps the choice. */
  readonly showInSidebar: (origin: string, shown: boolean) => Promise<void>;
  /**
   * Sends a thread this machine exported to one of the server's workspaces, with the person's
   * sign-in, named as coming from this machine. Changes nothing here.
   */
  readonly moveThread: (origin: string, workspace: string, bundle: unknown) => Promise<ThreadMoved>;
  /**
   * Asks for a thread of one of the server's workspaces as a bundle, with the person's sign-in, to
   * bring it back here. Changes nothing here.
   */
  readonly fetchThread: (
    origin: string,
    workspace: string,
    threadId: string,
  ) => Promise<ThreadFetched>;
  /** The thread is here now: its copy there becomes read-only, saying it came to this machine. */
  readonly settleThread: (
    origin: string,
    workspace: string,
    threadId: string,
    exportedAt: number,
  ) => Promise<ThreadSettled>;
  /**
   * Sends work from this machine to run there, as a new thread of one of the person's workspaces,
   * with their sign-in. What runs there runs under that workspace's rules. Changes nothing here.
   */
  readonly sendWork: (origin: string, workspace: string, work: WorkToSend) => Promise<WorkSent>;
  /** Whether a thread there could clone and push each repository. Changes nothing there. */
  readonly checkWork: (
    origin: string,
    workspace: string,
    repositories: readonly string[],
  ) => Promise<
    | { readonly ok: true; readonly reach: HostedRepositoryReach }
    | { readonly ok: false; readonly why: string }
  >;
  /**
   * The person's own machine in a workspace there, read or started unless it runs, for work sent
   * with none running. Only for a send the person makes: never stopped from here.
   */
  readonly machineWork: (
    origin: string,
    workspace: string,
    action: "get" | "start",
  ) => Promise<
    | { readonly ok: true; readonly machine: HostedMachine | "unoffered" }
    | { readonly ok: false; readonly why: string }
  >;
  /** Waits on a thread sent from here: only those, as the server checks again. */
  readonly waitWork: (
    origin: string,
    workspace: string,
    threadId: string,
    wait: WorkWait,
  ) => Promise<WorkWaited>;
  /** A message into a thread sent from here, as the person typed it. */
  readonly messageWork: (
    origin: string,
    workspace: string,
    threadId: string,
    message: {
      readonly text: string;
      readonly mode?: "queue" | "steer" | "interrupt";
      readonly clientKey: string;
    },
  ) => Promise<WorkMessaged>;
  /** Stops the turn a thread sent from here is working on. Takes authority away, so never paused. */
  readonly stopWork: (origin: string, workspace: string, threadId: string) => Promise<Done>;
  /** A decision: only from the lending sheet. */
  readonly lend: (origin: string, workspace: string, choice: LendChoice) => Promise<Done>;
  /**
   * A decision: only from the lending sheet. `shown` is what the person was shown: the folders,
   * which must still be the ones lent, and whether it said reads only, which is then kept.
   */
  readonly resume: (origin: string, workspace: string, shown?: ResumeShown) => Promise<Done>;
  /** The apps lent to a workspace changed (`HostedDeviceOptions.apps`): its server is told. */
  readonly appsChanged: (origin: string) => void;
  /** Takes authority away: the local window may call it. */
  readonly stop: (origin: string, workspace: string) => Promise<void>;
  /** A decision: only from the lending sheet. */
  readonly liftPause: (origin: string) => Promise<void>;
  /**
   * A decision, only from a window the main process owns: the settings were found edited, and
   * the person chose to set them aside, with the log, and start with nothing lent.
   */
  readonly startAfresh: () => Promise<Done>;
  /** The grants for turns the person sends from this machine, for the hosted view. */
  readonly grants: (origin: string) => GrantLedger | undefined;
  /**
   * A grant for the message the person is sending to `thread` of `workspace` now, from the
   * server's site in its window: only while this machine lends to that workspace and is
   * connected to it, signed in. `agoMs` is how long ago they sent it, for a grant asked for late:
   * its ten minutes count from the message.
   */
  readonly turnGrant: TurnGrantFor;
  /** The person opened `workspace`: a lent connection to it that waits to dial again dials now. */
  readonly dialSoon: (origin: string, workspace: string) => void;
  /** Where the server's own site shows `workspace`, for its window or, where it names one, a pane. */
  readonly sitePage: (
    origin: string,
    workspace: string,
    place?: "window" | "pane",
  ) => string | undefined;
  /**
   * A one-time sign-in to the server's site for `workspace`'s window (`hosted-site-sign-in.ts`),
   * or undefined when the server or the sign-in offers none: the window opens the page then.
   */
  readonly siteSignIn: (origin: string, workspace: string) => Promise<SiteSignIn | undefined>;
  /**
   * Sends `agent`'s login on this computer to the server, for its site's call in the window of
   * `workspace` that main took (`site-window.ts`): `refused`, with nothing read, unless this
   * machine is signed in there, the workspace is one it lists, and the server names the agent's
   * addresses (`agent_login_endpoints`). Then `agent-login.ts` reads, asks and sends.
   */
  readonly sendAgentLogin: (
    origin: string,
    workspace: string,
    agent: HostedSiteAgent,
    with_: {
      readonly read: () => Promise<AgyRead>;
      readonly confirm: (
        facts: AgentLoginFacts,
        still: () => boolean,
      ) => Promise<AgentLoginConfirmed>;
      readonly fetch: SiteFetch;
      readonly current: () => boolean;
      readonly there: () => boolean;
      readonly focused: () => boolean;
    },
  ) => Promise<HostedSiteAgentLogin>;
  /**
   * Ends every connection and closes the log, as a quit does. A renewal under way is waited for,
   * briefly (`HOSTED_SETTLE_MS`), so the refresh token it rotates is kept; none starts after.
   */
  readonly close: () => Promise<void>;
}

const SETTINGS_FILE = "device-settings.json";
const LOG_FILE = "device-log.jsonl";
const FILES_SECRET = "device-files";
const keyName = (origin: string) => `device-key ${origin}`;
const signInName = (origin: string) => `device-sign-in ${origin}`;
const SERVERS_MOST = 16;

const derived = (secret: Buffer, use: string) =>
  createHmac("sha256", secret).update(`gram-device-${use}-v1`).digest();

type Store = Pick<DeviceSecrets, "get" | "set" | "remove">;

const memorySecrets = (): Store => {
  const kept = new Map<string, string>();
  return {
    get: async (name) => kept.get(name),
    set: async (name, value) => {
      kept.set(name, value);
    },
    remove: async (name) => {
      kept.delete(name);
    },
  };
};

const CLOSING: Done = { ok: false, why: "Gram is closing." };

const stopLending = async (server: Server) => {
  await server.starting?.catch(() => undefined);
  const { lending, scope } = server;
  server.lending = undefined;
  server.scope = undefined;
  if (lending !== undefined) await lending.stop("away");
  if (scope !== undefined) await Effect.runPromise(Scope.close(scope, Exit.void));
  server.connected.clear();
};

const refusedForThreads = (server: Server | undefined, workspace: string) => {
  if (server === undefined || server.keeper.signedOut()) return NOT_SIGNED_IN;
  if (server.limits.paused())
    return {
      ok: false as const,
      why: "You paused this computer for that server. Lift the pause under Settings → Hosted first.",
    };
  if (!server.workspaces.some((each) => each.id === workspace))
    return { ok: false as const, why: "That workspace isn't one of yours there." };
  return undefined;
};

/** Loads what was saved and keeps it: lending is never on at start, only offered to resume. */
export const makeHostedDevice = async (options: HostedDeviceOptions): Promise<HostedDevice> => {
  const servers = new Map<string, Server>();
  const retained = new Map<string, Retained>();
  const accepted = new Set<string>();
  const signingIn = new Set<string>();
  const closing = new AbortController();
  const changed = () => options.changed?.();
  let unavailable: LendingUnavailable | undefined;
  let settings: DeviceSettings = EMPTY_DEVICE_SETTINGS;
  let log: DeviceLog | undefined;
  let fileKeys: { settings: Buffer; log: Buffer } | undefined;
  let closed = false;
  let secrets: Store = options.secrets;
  const settleAll = () =>
    Promise.all([...servers.values()].map((server) => server.keeper.settle()));
  const stopMaking = () => {
    closed = true;
    closing.abort();
    void settleAll();
  };
  if (options.stopping?.aborted === true) stopMaking();
  else options.stopping?.addEventListener("abort", stopMaking, { once: true });
  const untilClosing: Fetch = (input, init) =>
    options.fetch(input, {
      ...init,
      signal: init.signal == null ? closing.signal : AbortSignal.any([init.signal, closing.signal]),
    });

  let strong = false;
  try {
    strong = await options.secrets.strong();
  } catch {
    strong = false;
  }
  if (!strong) unavailable = "no-keyring";
  else if (!options.presence.known()) unavailable = "no-lock-signal";

  if (unavailable === undefined) {
    try {
      let secret = await secrets.get(FILES_SECRET);
      if (secret === undefined) {
        secret = randomBytes(32).toString("base64url");
        await secrets.set(FILES_SECRET, secret);
      }
      const bytes = Buffer.from(secret, "base64url");
      fileKeys = { settings: derived(bytes, "settings"), log: derived(bytes, "log") };
    } catch {
      unavailable = "no-keyring";
    }
  }
  if (fileKeys !== undefined)
    try {
      const read = await readDeviceSettings(
        join(options.dataDir, SETTINGS_FILE),
        fileKeys.settings,
      );
      if (read.ok) {
        log = await openDeviceLog(
          join(options.dataDir, LOG_FILE),
          fileKeys.log,
          "logHead" in read ? read.logHead : undefined,
        );
        settings = read.settings;
      } else unavailable = "settings-edited";
    } catch {
      unavailable = "settings-edited";
    }
  if (unavailable === "no-keyring" || unavailable === "no-lock-signal") secrets = memorySecrets();
  for (const saved of settings.servers) accepted.add(saved.origin);

  const snapshot = (): DeviceSettings => ({
    v: 1,
    servers: [
      ...[...servers.values()].map(savedOf),
      ...[...retained.values()].map((kept) => kept.saved),
    ],
    ...(log === undefined ? {} : { log: log.head() }),
  });

  let writing: Promise<void> = Promise.resolve();
  const save = (): Promise<void> => {
    const keys = fileKeys;
    if (keys === undefined || unavailable !== undefined || closed) return Promise.resolve();
    writing = writing
      .catch(() => undefined)
      .then(() =>
        writeDeviceSettings(join(options.dataDir, SETTINGS_FILE), keys.settings, snapshot()),
      );
    return writing;
  };

  const logLine = async (entry: DeviceLogEntry): Promise<unknown> => {
    if (log === undefined) return undefined;
    await log.append(entry);
    changed();
    return save().catch(() => undefined);
  };

  const readActivity = async (most: number): Promise<DeviceActivity> => {
    const open = log;
    const keys = fileKeys;
    if (open === undefined || keys === undefined || closed)
      return { kept: false, intact: true, setAside: false, entries: [], more: false };
    const read = await readDeviceLog(join(options.dataDir, LOG_FILE), keys.log, open.head());
    const count = Math.max(0, Math.floor(most));
    return {
      kept: true,
      intact: read.intact,
      setAside: open.foundEdited,
      entries: read.entries.slice(Math.max(0, read.entries.length - count)).toReversed(),
      more: read.entries.length > count,
    };
  };
  let reading:
    | { readonly most: number; readonly lines: number; readonly read: Promise<DeviceActivity> }
    | undefined;

  const mayLend = () => unavailable === undefined && !closed;

  const startLending = (server: Server): Promise<void> => {
    server.starting ??= startLendingNow(server).finally(() => {
      server.starting = undefined;
    });
    return server.starting;
  };

  const startLendingNow = async (server: Server) => {
    if (
      !server.deviceRegistered ||
      server.lending !== undefined ||
      !mayLend() ||
      servers.get(server.origin) !== server
    )
      return;
    const scope = await Effect.runPromise(Scope.make());
    server.scope = scope;
    server.lending = await Effect.runPromise(
      makeServerLending({
        origin: server.origin,
        discovery: server.discovery,
        key: server.key,
        deviceId: server.deviceId,
        platform: options.platform,
        personId: server.keeper.subject,
        keeper: server.keeper,
        grants: server.grants,
        limits: server.limits,
        workspaces: () => lentNowOf(server, options.apps),
        present: () => mayLend() && !server.keeper.signedOut() && options.presence.present(),
        ask: options.ask,
        appHost: options.apps,
        environment: options.environment,
        log: logLine,
        now: options.now,
        elapsed: options.elapsed,
        ...(options.connect === undefined ? {} : { connect: options.connect }),
        onConnection: (workspace, state) => {
          if (state === "connected") server.connected.add(workspace);
          else server.connected.delete(workspace);
          changed();
        },
      }).pipe(Scope.provide(scope)),
    );
  };

  const sync = (server: Server) => {
    server.lending?.sync();
    changed();
  };

  const endedByServer = (server: Server) => {
    if (servers.get(server.origin) !== server) return;
    server.grants.withdraw({ origin: server.origin });
    for (const lent of server.lent.values()) lent.state = "resume";
    server.problem = "The server ended the sign-in. Sign in again.";
    void stopLending(server).catch(() => undefined);
    void secrets.remove(signInName(server.origin)).catch(() => undefined);
    changed();
  };

  const keeperFor = (
    origin: string,
    discovery: HostedDiscovery,
    key: KeyObject,
    signIn: StoredSignIn,
    ended: () => void,
    marked?: (mark: string, formerMarks: ReadonlyArray<string>) => void,
  ): TokenKeeper =>
    signInKeeper({
      origin,
      discovery,
      key,
      signIn,
      keep: (stored) => secrets.set(signInName(origin), JSON.stringify(stored)),
      fetch: options.fetch,
      now: options.elapsed,
      ended,
      ...(marked === undefined ? {} : { marked }),
    });

  const makeServer = (
    origin: string,
    discovery: HostedDiscovery,
    key: KeyObject,
    signIn: StoredSignIn,
    saved?: SavedServer,
    keeper?: TokenKeeper,
  ): Server => {
    const marks = markTaker<Server>(changed);
    const server: Server = {
      origin,
      discovery,
      key,
      deviceId: signIn.deviceId,
      deviceRegistered: signIn.deviceRegistered !== false,
      keeper:
        keeper ??
        keeperFor(origin, discovery, key, signIn, () => endedByServer(server), marks.marked),
      machineMark: signIn.machineMark,
      formerMarks: signIn.formerMarks ?? [],
      limits: makeAskLimits(options.elapsed, { paused: saved?.paused ?? false }, () => {
        void server.lending?.stop("paused");
        void save().catch(() => undefined);
        changed();
      }),
      grants: makeGrantLedger(key, options.now, options.elapsed),
      workspaces: [],
      listed: saved?.listed ?? [],
      sidebar: saved?.sidebar !== "hidden",
      asks: saved?.asks?.mark === signIn.machineMark ? saved?.asks : undefined,
      lent: new Map(),
      connected: new Set(),
    };
    marks.take(server);
    for (const workspace of saved?.workspaces ?? [])
      server.lent.set(workspace.id, {
        state: "resume",
        readOnly: workspace.readOnly,
        folders: new Map(
          workspace.folders.map((folder) => [
            folder.id,
            {
              label: folder.label,
              path: folder.path,
              device: folder.device,
              inode: folder.inode,
              born: folder.born,
              bounds: options.bounds,
            },
          ]),
        ),
      });
    return server;
  };

  const refresh = async (server: Server): Promise<Done> => {
    const listed = await listHostedWorkspaces({
      discovery: server.discovery,
      keeper: server.keeper,
      key: server.key,
      fetch: options.fetch,
    });
    if (!listed.ok) {
      if (!server.keeper.signedOut()) server.problem = listed.why;
      changed();
      return listed;
    }
    server.workspaces = server.deviceRegistered
      ? listed.workspaces
      : listed.workspaces.map((workspace) => ({ ...workspace, devices: "off" }));
    server.problem = undefined;
    const before = JSON.stringify(server.listed);
    server.listed = listedOf(server.workspaces);
    let resave = JSON.stringify(server.listed) !== before;
    for (const id of server.lent.keys()) {
      const listedNow = server.workspaces.find((workspace) => workspace.id === id);
      if (listedNow !== undefined && listedNow.devices !== "off") continue;
      server.lent.delete(id);
      server.grants.withdraw({ origin: server.origin, workspace: id });
      resave = true;
    }
    sync(server);
    if (resave) await save().catch(() => undefined);
    return { ok: true };
  };

  const restore = async (saved: SavedServer): Promise<Done> => {
    if (signingIn.has(saved.origin)) return { ok: false, why: "Signing in there already." };
    signingIn.add(saved.origin);
    const still = () => retained.get(saved.origin)?.saved === saved;
    const keep = (why: string, ended?: true): Done => {
      if (still()) retained.set(saved.origin, { saved, problem: why, ...(ended ? { ended } : {}) });
      return { ok: false, why };
    };
    try {
      const signIn = parseSignIn(await secrets.get(signInName(saved.origin)));
      const pem = await secrets.get(keyName(saved.origin));
      if (signIn === undefined || pem === undefined) {
        return keep("Signed out. Sign in again.", true);
      }
      const found = await discoverHosted(saved.origin, untilClosing);
      if (!found.ok || found.origin !== saved.origin) {
        return keep("Gram couldn't reach this server.");
      }
      if (closed) return CLOSING;
      if (!still()) return { ok: false, why: "Not signed in there." };
      const server = makeServer(
        saved.origin,
        found.discovery,
        devicePrivateKeyFrom(pem),
        signIn,
        saved,
      );
      retained.delete(saved.origin);
      servers.set(saved.origin, server);
      await startLending(server);
      void refresh(server).catch(() => undefined);
      return { ok: true };
    } catch {
      return keep("Gram couldn't read this server's sign-in.");
    } finally {
      signingIn.delete(saved.origin);
    }
  };

  for (const saved of settings.servers)
    retained.set(saved.origin, { saved, problem: "Connecting to the server." });
  for (const saved of settings.servers) if (!closed) await restore(saved);

  const known = (origin: string) => servers.get(origin);

  const callsOf = (server: Server) => ({
    discovery: server.discovery,
    keeper: server.keeper,
    key: server.key,
    fetch: options.fetch,
  });

  const machineFrom = () => [...options.machineName].slice(0, 200).join("") || "this computer";

  const unwatch = options.presence.onChange(() => {
    for (const server of servers.values()) sync(server);
  });

  const signIn = async (typed: string, signal?: AbortSignal): Promise<Done> => {
    if (closed) return CLOSING;
    const found = await discoverHosted(typed, options.fetch);
    if (closed) return CLOSING;
    if (!found.ok) return found;
    const { origin } = found;
    const there = servers.get(origin);
    if (there !== undefined && !there.keeper.signedOut())
      return { ok: false, why: "You are signed in there already." };
    if (signingIn.has(origin)) return { ok: false, why: "Signing in there already." };
    const replacing = there !== undefined || retained.has(origin);
    const starting = [...signingIn].filter((each) => !servers.has(each) && !retained.has(each));
    if (!replacing && servers.size + retained.size + starting.length >= SERVERS_MOST)
      return {
        ok: false,
        why: `Gram keeps at most ${SERVERS_MOST} servers. Sign out of one first.`,
      };
    signingIn.add(origin);
    const undo: Array<() => Promise<unknown>> = [];
    const giveUp = async (done: Done): Promise<Done> => {
      for (const step of undo.toReversed()) await step().catch(() => undefined);
      return done;
    };
    try {
      if (!accepted.has(origin)) {
        const yes = await options.confirmServer({ origin, name: found.discovery.name });
        if (closed) return CLOSING;
        if (!yes) return { ok: false, why: "Not signed in." };
      }
      const stored = await secrets.get(keyName(origin));
      const pem = stored ?? generateDeviceKey().privateKeyPem;
      if (stored === undefined) {
        await secrets.set(keyName(origin), pem);
        undo.push(() => secrets.remove(keyName(origin)));
      }
      if (closed) return await giveUp(CLOSING);
      const key = devicePrivateKeyFrom(pem);
      const signed = await signInHosted({
        discovery: found.discovery,
        key,
        openBrowser: options.openBrowser,
        fetch: options.fetch,
        now: options.elapsed,
        signal: signal === undefined ? closing.signal : AbortSignal.any([signal, closing.signal]),
        deviceName: options.machineName,
      });
      if (closed) return await giveUp(CLOSING);
      if (!signed.ok) return await giveUp(signed);
      if (signed.tokens.refreshToken === undefined)
        return await giveUp({ ok: false, why: "The server gave no lasting sign-in." });
      const scopes = signed.tokens.grantedScopes;
      const registerDevice =
        scopes === undefined ||
        (scopes.includes("device:register") && scopes.includes("device:connect"));
      const first: StoredSignIn = {
        subject: signed.tokens.subject,
        refreshToken: signed.tokens.refreshToken,
        deviceId: deviceIdOf(devicePublicKeyText(key)),
        ...(registerDevice ? {} : { deviceRegistered: false }),
        machineMark: machineMarkFor(origin, signed.tokens.subject, signed.tokens.organization),
        ...(signed.tokens.organization === undefined ? {} : { machineMarkOrg: true as const }),
      };
      const previous = await secrets.get(signInName(origin));
      await secrets.set(signInName(origin), JSON.stringify(first));
      undo.push(() =>
        previous === undefined
          ? secrets.remove(signInName(origin))
          : secrets.set(signInName(origin), previous),
      );
      const marks = markTaker<Server>(changed);
      const ended = () => marks.with(endedByServer);
      const keeper = keeperFor(origin, found.discovery, key, first, ended, marks.marked);
      undo.push(() => keeper.signOut());
      if (closed) return await giveUp(CLOSING);
      if (registerDevice) {
        const registered = await registerHostedDevice({
          discovery: found.discovery,
          keeper,
          key,
          fetch: options.fetch,
          name: options.machineName,
          platform: options.platform,
        });
        if (!registered.ok) return await giveUp(registered);
        if (stored === undefined)
          undo.push(() =>
            forgetHostedDevice({
              discovery: found.discovery,
              keeper,
              key,
              fetch: options.fetch,
              deviceId: first.deviceId,
            }),
          );
      }
      if (closed) return await giveUp(CLOSING);
      if (keeper.signedOut()) return await giveUp({ ok: false, why: "The sign-in ended." });
      const current = servers.get(origin);
      const kept = retained.get(origin);
      const carried = current === undefined ? kept?.saved : savedOf(current);
      const before = carried === undefined ? undefined : signedInAfresh(carried);
      const server = makeServer(origin, found.discovery, key, first, before, keeper);
      servers.delete(origin);
      retained.delete(origin);
      servers.set(origin, server);
      if (!deviceSettingsFit(snapshot())) {
        servers.delete(origin);
        if (current !== undefined) servers.set(origin, current);
        if (kept !== undefined) retained.set(origin, kept);
        return await giveUp({
          ok: false,
          why: `Gram keeps at most ${SERVERS_MOST} servers. Sign out of one first.`,
        });
      }
      marks.take(server);
      if (current !== undefined) await stopLending(current);
      accepted.add(origin);
      await save().catch(() => undefined);
      await startLending(server);
      await refresh(server);
      return { ok: true };
    } finally {
      signingIn.delete(origin);
    }
  };

  return {
    state: () => viewOf(servers.values(), retained.values(), unavailable),

    showInSidebar: async (origin, shown) => {
      const server = known(origin);
      const kept = retained.get(origin);
      if (server !== undefined) server.sidebar = shown;
      else if (kept !== undefined)
        retained.set(origin, { ...kept, saved: savedWithSidebar(kept.saved, shown) });
      else return;
      await save().catch(() => undefined);
      changed();
    },

    signIn,

    signOut: async (origin) => {
      const server = known(origin);
      let site: Done = { ok: true };
      if (server === undefined) {
        if (!retained.delete(origin)) return site;
      } else {
        servers.delete(origin);
        server.grants.withdraw({ origin });
        await stopLending(server);
        if (server.deviceRegistered && !server.keeper.signedOut())
          await forgetHostedDevice({
            discovery: server.discovery,
            keeper: server.keeper,
            key: server.key,
            fetch: options.fetch,
            deviceId: server.deviceId,
          });
        site = await signOutOfSite({ ...callsOf(server), origin });
        await server.keeper.signOut();
      }
      accepted.delete(origin);
      await secrets.remove(signInName(origin)).catch(() => undefined);
      await secrets.remove(keyName(origin)).catch(() => undefined);
      await save().catch(() => undefined);
      changed();
      return site;
    },

    moveThread: async (origin, workspace, bundle) => {
      const server = known(origin);
      const refused = refusedForThreads(server, workspace);
      if (refused !== undefined || server === undefined) return refused ?? NOT_SIGNED_IN;
      return importHostedThread({
        discovery: server.discovery,
        keeper: server.keeper,
        key: server.key,
        fetch: options.fetch,
        workspaceId: workspace,
        bundle,
        from: machineFrom(),
      });
    },

    fetchThread: async (origin, workspace, threadId) => {
      const server = known(origin);
      const refused = refusedForThreads(server, workspace);
      if (refused !== undefined || server === undefined) return refused ?? NOT_SIGNED_IN;
      return exportHostedThread({
        discovery: server.discovery,
        keeper: server.keeper,
        key: server.key,
        fetch: options.fetch,
        workspaceId: workspace,
        threadId,
      });
    },

    settleThread: async (origin, workspace, threadId, exportedAt) => {
      const server = known(origin);
      const refused = refusedForThreads(server, workspace);
      if (refused !== undefined || server === undefined) return refused ?? NOT_SIGNED_IN;
      return settleHostedThread({
        discovery: server.discovery,
        keeper: server.keeper,
        key: server.key,
        fetch: options.fetch,
        workspaceId: workspace,
        threadId,
        exportedAt,
        to: machineFrom(),
      });
    },

    sendWork: async (origin, workspace, work) => {
      const server = known(origin);
      const refused = refusedForThreads(server, workspace);
      if (refused !== undefined || server === undefined) return refused ?? NOT_SIGNED_IN;
      return startHostedThread({
        ...callsOf(server),
        workspaceId: workspace,
        repositories: work.repositories,
        text: work.text,
        ...(work.title === undefined ? {} : { title: work.title }),
        ...(work.branch === undefined ? {} : { branch: work.branch }),
        clientKey: work.clientKey,
      });
    },

    checkWork: async (origin, workspace, repositories) => {
      const server = known(origin);
      const refused = refusedForThreads(server, workspace);
      if (refused !== undefined || server === undefined) return refused ?? NOT_SIGNED_IN;
      return checkHostedRepositories({ ...callsOf(server), workspaceId: workspace, repositories });
    },

    machineWork: async (origin, workspace, action) => {
      const server = known(origin);
      const refused = refusedForThreads(server, workspace);
      if (refused !== undefined || server === undefined) return refused ?? NOT_SIGNED_IN;
      return hostedMachine({ ...callsOf(server), workspaceId: workspace, action });
    },

    waitWork: async (origin, workspace, threadId, wait) => {
      const server = known(origin);
      const refused = refusedForThreads(server, workspace);
      if (refused !== undefined || server === undefined) return refused ?? NOT_SIGNED_IN;
      return waitHostedThread({
        ...callsOf(server),
        workspaceId: workspace,
        threadId,
        ...(wait.after === undefined ? {} : { after: wait.after }),
        ...(wait.until === undefined ? {} : { until: wait.until }),
        ...(wait.timeoutSeconds === undefined ? {} : { timeoutSeconds: wait.timeoutSeconds }),
      });
    },

    messageWork: async (origin, workspace, threadId, message) => {
      const server = known(origin);
      const refused = refusedForThreads(server, workspace);
      if (refused !== undefined || server === undefined) return refused ?? NOT_SIGNED_IN;
      return messageHostedThread({
        ...callsOf(server),
        workspaceId: workspace,
        threadId,
        text: message.text,
        ...(message.mode === undefined ? {} : { mode: message.mode }),
        clientKey: message.clientKey,
      });
    },

    ...hostedWorkerMachines({
      servers: () => servers.values(),
      known,
      callsOf,
      unrestored: (origin) => {
        const kept = retained.get(origin);
        return kept === undefined ? undefined : { ended: kept.ended === true, why: kept.problem };
      },
    }),
    ...hostedAsks({ servers: () => servers.values(), callsOf }),
    ...hostedCompanions({ servers: () => servers.values(), callsOf, machineFrom }),
    ...asksDecisions({ known, save, changed }),

    stopWork: async (origin, workspace, threadId) => {
      const server = known(origin);
      if (server === undefined || server.keeper.signedOut()) return NOT_SIGNED_IN;
      return stopHostedThread({ ...callsOf(server), workspaceId: workspace, threadId });
    },

    refresh: async (origin) => {
      const server = known(origin);
      if (server !== undefined) return refresh(server);
      const kept = retained.get(origin);
      if (kept === undefined) return { ok: false, why: "Not signed in there." };
      const done = await restore(kept.saved);
      changed();
      return done;
    },

    lend: async (origin, workspace, choice) => {
      const server = known(origin);
      if (server === undefined || server.keeper.signedOut())
        return { ok: false, why: "Not signed in there." };
      if (!mayLend()) return { ok: false, why: "Lending isn't available on this computer." };
      const listed = server.workspaces.find((each) => each.id === workspace);
      if (listed === undefined || listed.devices === "off")
        return { ok: false, why: "The organisation doesn't allow lending to this workspace." };
      const folders = new Map<string, KeptFolder>();
      for (const chosen of choice.folders) {
        const checked = await checkLendable(chosen.path, options.bounds);
        if (!checked.ok) return { ok: false, why: `${chosen.path}: ${checked.why}` };
        if (
          checked.path !== chosen.path ||
          (chosen.seen !== undefined &&
            (chosen.seen.device !== checked.device || chosen.seen.inode !== checked.inode))
        )
          return { ok: false, why: `${chosen.path} changed since you chose it. Choose it again.` };
        folders.set(folderId(), {
          label: chosen.label,
          path: checked.path,
          device: checked.device,
          inode: checked.inode,
          born: checked.born,
          bounds: options.bounds,
        });
      }
      if (folders.size === 0 && lentAppsOf(server, workspace, options.apps).size === 0)
        return { ok: false, why: "Pick at least one folder." };
      if (!mayLend() || known(origin) !== server)
        return { ok: false, why: "Lending isn't available on this computer." };
      const before = server.lent.get(workspace);
      const putBack = () => {
        if (before === undefined) server.lent.delete(workspace);
        else server.lent.set(workspace, before);
      };
      const lent: Lent = { state: "saving", folders, readOnly: choice.readOnly };
      server.lent.set(workspace, lent);
      if (!deviceSettingsFit(snapshot())) {
        putBack();
        return {
          ok: false,
          why: "That's more than Gram keeps: at most 32 folders, each label at most 128 characters.",
        };
      }
      try {
        await save();
      } catch {
        if (server.lent.get(workspace) === lent) putBack();
        sync(server);
        return { ok: false, why: "Gram couldn't save what you lent, so nothing is lent." };
      }
      if (server.keeper.signedOut()) {
        if (server.lent.get(workspace) === lent) lent.state = "resume";
        changed();
        return { ok: false, why: "The sign-in ended. Sign in again." };
      }
      if (server.lent.get(workspace) !== lent || known(origin) !== server)
        return { ok: false, why: "Lending was stopped." };
      lent.state = "on";
      sync(server);
      return { ok: true };
    },

    resume: async (origin, workspace, shown) => {
      const server = known(origin);
      const lent = server?.lent.get(workspace);
      if (server === undefined || lent === undefined || lent.state !== "resume")
        return { ok: false, why: "Nothing to resume." };
      const same = (ids: ReadonlyArray<string>) =>
        ids.length === lent.folders.size && ids.every((id) => lent.folders.has(id));
      if (shown !== undefined && !same(shown.folders))
        return { ok: false, why: "What was lent changed. Try again." };
      if (lent.folders.size === 0 && lentAppsOf(server, workspace, options.apps).size === 0)
        return { ok: false, why: "Nothing to resume." };
      if (server.keeper.signedOut()) return { ok: false, why: "Sign in there again first." };
      if (!mayLend()) return { ok: false, why: "Lending isn't available on this computer." };
      const listed = server.workspaces.find((each) => each.id === workspace);
      if (listed === undefined)
        return { ok: false, why: "Gram hasn't got this workspace from the server yet. Try again." };
      if (listed.devices === "off")
        return { ok: false, why: "The organisation doesn't allow lending to this workspace." };
      for (const folder of lent.folders.values()) {
        const checked = await checkLendable(folder.path, options.bounds);
        if (!checked.ok || !isSameFolder(folder, checked))
          return { ok: false, why: `${folder.path} isn't the folder you lent. Lend it again.` };
      }
      if (server.lent.get(workspace) !== lent || !mayLend())
        return { ok: false, why: "Nothing to resume." };
      if (shown !== undefined && !same(shown.folders))
        return { ok: false, why: "What was lent changed. Try again." };
      if (shown?.readOnly === true) lent.readOnly = true;
      lent.state = "on";
      sync(server);
      return { ok: true };
    },

    appsChanged: (origin) => {
      const server = known(origin);
      if (server !== undefined) sync(server);
    },

    stop: async (origin, workspace) => {
      const server = known(origin);
      if (server === undefined || !server.lent.has(workspace)) return;
      server.lent.delete(workspace);
      server.grants.withdraw({ origin, workspace });
      sync(server);
      await save().catch(() => undefined);
    },

    liftPause: async (origin) => {
      const server = known(origin);
      if (closed || server === undefined || !server.limits.paused()) return;
      server.limits.lift();
      await save().catch(() => undefined);
      sync(server);
    },

    startAfresh: async () => {
      const keys = fileKeys;
      if (unavailable !== "settings-edited" || keys === undefined || closed)
        return { ok: false, why: "There is nothing to set aside." };
      const aside = `edited-${options.now()}-${randomBytes(4).toString("hex")}`;
      try {
        const old = log;
        log = undefined;
        await old?.close();
        for (const file of [SETTINGS_FILE, LOG_FILE]) {
          const path = join(options.dataDir, file);
          await rename(path, `${path}.${aside}`).catch((error: unknown) => {
            if (errnoCode(error) !== "ENOENT") throw error;
          });
        }
        log = await openDeviceLog(join(options.dataDir, LOG_FILE), keys.log);
      } catch {
        return { ok: false, why: "Gram couldn't set the old settings aside." };
      }
      settings = EMPTY_DEVICE_SETTINGS;
      unavailable = undefined;
      try {
        await save();
      } catch {
        unavailable = "settings-edited";
        return { ok: false, why: "Gram couldn't write new settings." };
      }
      for (const server of servers.values()) await startLending(server);
      changed();
      return { ok: true };
    },

    grants: (origin) => known(origin)?.grants,

    turnGrant: (origin, workspace, thread, agoMs) => {
      const server = known(origin);
      if (
        server === undefined ||
        server.keeper.signedOut() ||
        server.limits.paused() ||
        server.lent.get(workspace)?.state !== "on" ||
        !server.connected.has(workspace)
      )
        return undefined;
      return server.grants.mint({ origin, workspace, thread }, agoMs);
    },

    dialSoon: (origin, workspace) => known(origin)?.lending?.dialSoon(workspace),

    sitePage: (origin, workspace, place = "window") => {
      const server = known(origin);
      if (server === undefined || !server.workspaces.some((each) => each.id === workspace))
        return undefined;
      const { workspace_pages: pages, workspace_pane_pages: panes } = server.discovery;
      if (place === "pane")
        return panes === undefined ? undefined : `${panes}${encodeURIComponent(workspace)}`;
      return pages === undefined ? `${origin}/` : `${pages}${encodeURIComponent(workspace)}`;
    },

    siteSignIn: async (origin, workspace) => {
      const server = known(origin);
      if (server === undefined || !server.workspaces.some((each) => each.id === workspace))
        return undefined;
      return hostedSiteSignIn({ ...callsOf(server), origin, workspaceId: workspace });
    },

    sendAgentLogin: async (origin, workspace, agent, with_) => {
      const server = known(origin);
      const listed = server?.workspaces.find((each) => each.id === workspace);
      const endpoints = server?.discovery.agent_login_endpoints?.[agent];
      if (
        server === undefined ||
        listed === undefined ||
        endpoints === undefined ||
        !origin.startsWith("https://") ||
        server.discovery.account_endpoint === undefined ||
        closed ||
        server.keeper.signedOut()
      )
        return { outcome: "refused" };
      const subject = server.keeper.subject;
      const signedInAsBefore = () =>
        !closed &&
        known(origin) === server &&
        !server.keeper.signedOut() &&
        server.keeper.subject === subject;
      return importAgentLogin({
        origin,
        endpoints,
        key: server.key,
        nonce: server.keeper.nonce,
        facts: {
          server: server.discovery.name,
          host: new URL(origin).host,
          organisation: listed.organisation,
        },
        account: () => hostedAccount(callsOf(server)),
        read: with_.read,
        confirm: with_.confirm,
        fetch: with_.fetch,
        current: () => signedInAsBefore() && with_.current(),
        there: () => signedInAsBefore() && with_.there(),
        focused: with_.focused,
        elapsed: options.elapsed,
      });
    },

    activity: (most) => {
      const lines = log?.head().count ?? -1;
      if (reading?.most !== most || reading.lines !== lines) {
        const read = readActivity(most).finally(() => {
          if (reading?.read === read) reading = undefined;
        });
        reading = { most, lines, read };
      }
      return reading.read;
    },

    close: async () => {
      closed = true;
      closing.abort();
      const settled = settleAll();
      try {
        unwatch();
        await Promise.all([...servers.values()].map(stopLending));
        await writing.catch(() => undefined);
        await log?.close();
      } finally {
        await settled;
      }
    },
  } satisfies HostedDevice;
};
