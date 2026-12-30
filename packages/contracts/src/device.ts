import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import { DEVICE_APPS_MOST, DeviceApp, DeviceAppSeen } from "./device-app.ts";
import * as AgentLogins from "./hosted-agent-login.ts";
import { hostedLogoFromData } from "./hosted-logo.ts";
import { hostedOrigin } from "./hosted-origin.ts";
import type { WorkerMachineCall } from "./worker-machine-calls.ts";

/**
 * The device protocol's version, in the hello. Its own number, not the host protocol's: a device
 * serves `DeviceRpcs` and nothing of `HostRpcs`.
 */
export const DEVICE_PROTOCOL_VERSION = 1;

/** A command is at most this many UTF-8 bytes. */
export const DEVICE_COMMAND_MAX_BYTES = 8 * 1024;
/** A read sends at most this much of a file. */
export const DEVICE_READ_MAX_BYTES = 1024 * 1024;
/** A listing names at most this many entries. */
export const DEVICE_LIST_MAX_ENTRIES = 500;
/** A command's output is at most this much, the end kept. */
export const DEVICE_OUTPUT_MAX_BYTES = 256 * 1024;
/** A device lends at most this many folders to a workspace. */
export const DEVICE_FOLDERS_MOST = 32;
/** One `output` event carries at most this many characters. */
export const DEVICE_OUTPUT_EVENT_MAX = 64 * 1024;
/** A command runs this long unless the request asks for less, or for more up to the most. */
export const DEVICE_TIMEOUT_DEFAULT_MS = 2 * 60_000;
export const DEVICE_TIMEOUT_MOST_MS = 10 * 60_000;
/** An ask nobody answers is refused after this long. */
export const DEVICE_ASK_WAIT_MS = 5 * 60_000;
/** How long after the person writes to a thread from this machine that thread may ask. */
export const DEVICE_GRANT_TTL_MS = 10 * 60_000;
/**
 * How long after the person wrote it, by the time their computer signed, a turn may take a message
 * from the queue and still have their word. After it they may have forgotten what they asked for.
 */
export const DEVICE_QUEUE_WAIT_MOST_MS = 60 * 60_000;
/** How far a signed time may be from the verifier's clock. */
export const DEVICE_CLOCK_SKEW_MS = 2 * 60_000;

const Text = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const Id = Schema.String.check(Schema.isPattern(/^[\x21-\x7e]{1,128}$/));

/** A device's id, derived from its public key so no other key can claim it. */
export const DeviceId = Schema.String.check(Schema.isPattern(/^d-[a-f0-9]{24}$/)).pipe(
  Schema.brand("DeviceId"),
);
export type DeviceId = typeof DeviceId.Type;

/**
 * Why a device didn't do what it was asked. A fixed set, so a thread can say what happened without
 * the device describing its disk.
 */
export const DeviceRefusalReason = Schema.Literals([
  "not-allowed-by-person",
  "not-answered",
  "no-grant",
  "away",
  "outside-folders",
  "credential-path",
  "not-a-file",
  "too-many-requests",
  "paused",
  "read-only",
  "too-large",
  "not-for-this-person",
  "changed-request",
  "app-not-lent",
  "app-not-open",
  "app-busy",
  "app-stopped",
  "app-unavailable",
  "app-failed",
  "nobody-there",
]);
export type DeviceRefusalReason = typeof DeviceRefusalReason.Type;

/**
 * What the device knows without believing the server: its own person wrote to this thread from
 * its own app at `issuedAt`. Minted and signed by the device as the message leaves, and required
 * on every request of the turn that message started.
 */
export const TurnGrant = Schema.Struct({
  v: Schema.Literal(1),
  /** The hosted server's origin, as the person signed in to it. */
  origin: Text(512),
  workspace: Id,
  thread: Id,
  /** Random, so two grants for one thread at one instant differ. */
  nonce: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{16,64}$/)),
  issuedAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  expiresAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type TurnGrant = typeof TurnGrant.Type;

/** A grant with the device key's signature over `turnGrantBytes`, base64url. */
export const SignedTurnGrant = Schema.Struct({
  grant: TurnGrant,
  signature: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{86}$/)),
});
export type SignedTurnGrant = typeof SignedTurnGrant.Type;

/**
 * Fields as one byte string, each prefixed with its length as four big-endian bytes, so no choice
 * of field contents makes two different lists encode alike. A field with a lone surrogate isn't
 * text and has no bytes of its own, so it is refused rather than encoded as something else.
 */
export const lengthPrefixed = (fields: ReadonlyArray<string>): Uint8Array => {
  if (fields.some((field) => typeof field !== "string" || !field.isWellFormed()))
    throw new Error("A signed field isn't well-formed text");
  const encoder = new TextEncoder();
  const parts = fields.map((field) => encoder.encode(field));
  const bytes = new Uint8Array(parts.reduce((total, part) => total + 4 + part.length, 0));
  const view = new DataView(bytes.buffer);
  let at = 0;
  for (const part of parts) {
    view.setUint32(at, part.length);
    bytes.set(part, at + 4);
    at += 4 + part.length;
  }
  return bytes;
};

/** The bytes a turn grant's signature covers. */
export const turnGrantBytes = (grant: TurnGrant): Uint8Array =>
  lengthPrefixed([
    "gram-device-grant-v1",
    grant.origin,
    grant.workspace,
    grant.thread,
    grant.nonce,
    String(grant.issuedAt),
    String(grant.expiresAt),
  ]);

/** What a dial's signature names, so its headers work with no other token, person or workspace. */
export interface DeviceDial {
  readonly origin: string;
  readonly path: string;
  readonly workspace: string;
  /** The signed-in person's subject id, as the server issued it. */
  readonly subject: string;
  readonly deviceId: string;
  /** SHA-256 of the access token the dial carries, hex. */
  readonly tokenHash: string;
  readonly time: number;
  readonly nonce: string;
}

/** The bytes a dial's signature covers. */
export const deviceDialBytes = (dial: DeviceDial): Uint8Array =>
  lengthPrefixed([
    "gram-device-v1",
    dial.origin,
    dial.path,
    dial.workspace,
    dial.subject,
    dial.deviceId,
    dial.tokenHash,
    String(dial.time),
    dial.nonce,
  ]);

/** What a device signs to register its key: a challenge the server just gave this person. */
export interface DeviceRegistration {
  readonly origin: string;
  readonly subject: string;
  /** The raw Ed25519 public key, base64url. */
  readonly publicKey: string;
  readonly challenge: string;
}

/** The bytes a registration's signature covers. */
export const deviceRegistrationBytes = (registration: DeviceRegistration): Uint8Array =>
  lengthPrefixed([
    "gram-device-register-v1",
    registration.origin,
    registration.subject,
    registration.publicKey,
    registration.challenge,
  ]);

/** The headers a device proves itself with when it dials. */
export const DEVICE_ID_HEADER = "x-gram-device-id";
export const DEVICE_TIME_HEADER = "x-gram-device-time";
export const DEVICE_NONCE_HEADER = "x-gram-device-nonce";
export const DEVICE_SIGNATURE_HEADER = "x-gram-device-signature";

/** What an ask showed, which is what the person's answer is bound to. */
export interface DeviceApproval {
  readonly origin: string;
  readonly workspace: string;
  readonly requestId: string;
  readonly kind: "exec" | "read" | "list" | "app";
  /** The lent folder's real path; empty for an app. */
  readonly folder: string;
  /**
   * The real working folder of a command, the real path of the file or folder read, or the app's
   * own identifier on this machine: for several apps, a JSON array of theirs.
   */
  readonly target: string;
  /** The command, exactly as it will run; empty for anything else. */
  readonly command: string;
  /** The command's timeout, or how long the app may be used; zero for a read or a listing. */
  readonly timeoutMs: number;
}

/** The bytes an approval's hash covers. */
export const deviceApprovalBytes = (approval: DeviceApproval): Uint8Array =>
  lengthPrefixed([
    "gram-device-approval-v1",
    approval.origin,
    approval.workspace,
    approval.requestId,
    approval.kind,
    approval.folder,
    approval.target,
    approval.command,
    String(approval.timeoutMs),
  ]);

/** A lent folder as the server sees it: an opaque id and the label the person chose. */
export const DeviceFolder = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^f-[a-f0-9]{16}$/)),
  /** The folder's own name unless the person chose another; never its path. */
  label: Text(128),
});
export type DeviceFolder = typeof DeviceFolder.Type;

/** What the device can do for this workspace. `exec` is left out when lending is read only. */
export const DeviceCapability = Schema.Literals(["read", "exec"]);
export type DeviceCapability = typeof DeviceCapability.Type;

/**
 * `device.hello`. It carries nothing about the disk beyond the chosen labels, and neither the
 * machine's name nor the app's release.
 */
export const DeviceHello = Schema.Struct({
  protocol: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })),
  deviceId: DeviceId,
  platform: Schema.Literals(["darwin", "linux", "win32"]),
  capabilities: Schema.Array(DeviceCapability).check(Schema.isMaxLength(2)),
  folders: Schema.Array(DeviceFolder).check(Schema.isMaxLength(DEVICE_FOLDERS_MOST)),
  /** The apps a thread may ask to use. Left out when there are none. */
  apps: Schema.optionalKey(Schema.Array(DeviceApp).check(Schema.isMaxLength(DEVICE_APPS_MOST))),
  /** One yes may cover several apps, for as long as the task lasts (`DeviceAppAction`). */
  appTasks: Schema.optionalKey(Schema.Boolean),
  /**
   * It knows requests under a standing permission (`DeviceRequestBy.standing`). It doesn't say
   * whether any folder has one.
   */
  standing: Schema.optionalKey(Schema.Boolean),
  /**
   * It takes requests in a lent folder from any thread that works for its person, a worker's too,
   * with no grant: it goes by what they allowed there, or asks them.
   */
  anyThread: Schema.optionalKey(Schema.Boolean),
  /**
   * It says when it starts to ask the person (`device.asked`), and can draw the ask in the place a
   * thread's page keeps for it.
   */
  asks: Schema.optionalKey(Schema.Boolean),
  /** It counts a message's time from when its turn took it (`DeviceRequestBy.waitedMs`). */
  waits: Schema.optionalKey(Schema.Boolean),
  /** What it is called, for a person who has several. Its own word: it tells them apart, no more. */
  name: Schema.optionalKey(Text(64)),
});
export type DeviceHello = typeof DeviceHello.Type;

const whoAsks = {
  requestId: Id,
  thread: Schema.Struct({ id: Id, title: Text(256) }),
  actor: Schema.Struct({ id: Id, name: Text(128) }),
  othersWrote: Schema.optionalKey(Schema.Boolean),
  anotherPerson: Schema.optionalKey(Schema.Boolean),
  inChat: Schema.optionalKey(Schema.Boolean),
  waitedMs: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
};
/**
 * What every request in a lent folder says about itself. `thread.title`, `actor.name`,
 * `othersWrote` and `anotherPerson` are the server's word: shown, labelled as such, and never what
 * allows a request. `othersWrote`: another person wrote in the thread, or may have. With
 * `anotherPerson` it is known that one did; without it, the server can't tell who wrote part of it.
 * `inChat`: the thread shows the request as a row, whose page can keep a place for the ask; sent
 * only to a device whose hello says `asks`.
 * `waitedMs`: how long the person's message waited in the thread's queue before its turn took it,
 * which the grant's time is counted from; the device adds `DEVICE_QUEUE_WAIT_MOST_MS` at most, and it
 * is sent only to one whose hello says `waits`. `thread.id` is checked against the grant and
 * `actor.id` against the person signed in.
 */
export const DeviceRequestBy = {
  ...whoAsks,
  /** Absent only with `standing`: the person hasn't just written to the thread from this device. */
  grant: Schema.optionalKey(SignedTurnGrant),
  /**
   * The server's word that the thread works for this person, so it may ask under a permission they
   * gave beforehand. It allows nothing: the device goes by its own record of that, and one whose
   * hello says `anyThread` asks the person where it has none. Sent only to a device whose hello says
   * `standing` or `anyThread`.
   */
  standing: Schema.optionalKey(Schema.Boolean),
  folderId: DeviceFolder.fields.id,
};
/** Of a lent app, which is asked about each time and so always needs a grant. */
export const DeviceAppRequestBy = {
  ...whoAsks,
  grant: SignedTurnGrant,
  appId: DeviceApp.fields.id,
};

/**
 * How a request came to be allowed: by its own yes, one for its folder from now on, or one from
 * before. The device's word, for the record and the thread; absent from a device older than it.
 */
export const DeviceAllowedAs = Schema.Literals(["once", "hour", "always", "beforehand"]);
export type DeviceAllowedAs = typeof DeviceAllowedAs.Type;

const allowedBeforehand = {
  standing: Schema.optionalKey(Schema.Boolean),
  allowed: Schema.optionalKey(DeviceAllowedAs),
};

/** A path inside a lent folder: relative, with `/` between names. Checked again on the device. */
export const DeviceRelativePath = Text(4096);

export const DeviceRefused = Schema.Struct({
  kind: Schema.Literal("refused"),
  why: DeviceRefusalReason,
});
export type DeviceRefused = typeof DeviceRefused.Type;

/** `device.exec`, as it goes: asked, then refused, or started, its output and how it ended. */
export const DeviceExecEvent = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("asked") }),
  DeviceRefused,
  Schema.Struct({ kind: Schema.Literal("started"), ...allowedBeforehand }),
  Schema.Struct({
    kind: Schema.Literal("output"),
    stream: Schema.Literals(["stdout", "stderr"]),
    text: Text(DEVICE_OUTPUT_EVENT_MAX),
  }),
  Schema.Struct({
    kind: Schema.Literal("exit"),
    code: Schema.optionalKey(Schema.Int),
    signal: Schema.optionalKey(Text(32)),
    /** The output was over its limit and only its end was sent. */
    truncated: Schema.Boolean,
    /** The command ran past its timeout and was stopped. */
    timedOut: Schema.Boolean,
  }),
]);
export type DeviceExecEvent = typeof DeviceExecEvent.Type;

export const DeviceFileEntry = Schema.Struct({
  name: Text(1024),
  kind: Schema.Literals(["file", "folder", "other"]),
  size: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type DeviceFileEntry = typeof DeviceFileEntry.Type;

export const DeviceListResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("listed"),
    ...allowedBeforehand,
    entries: Schema.Array(DeviceFileEntry).check(Schema.isMaxLength(DEVICE_LIST_MAX_ENTRIES)),
    /** There were more entries than the limit. */
    truncated: Schema.Boolean,
  }),
  DeviceRefused,
]);
export type DeviceListResult = typeof DeviceListResult.Type;

export const DeviceReadResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("read"),
    ...allowedBeforehand,
    /** The file's bytes, base64. */
    data: Text(Math.ceil(DEVICE_READ_MAX_BYTES / 3) * 4),
    /** The file is longer than what was sent. */
    truncated: Schema.Boolean,
  }),
  DeviceRefused,
]);
export type DeviceReadResult = typeof DeviceReadResult.Type;

/**
 * `cantStart`, with `app-unavailable`: the device couldn't start what drives apps, and trying again
 * won't help. A field and not a reason of its own, which a server from before it couldn't read.
 */
export const DeviceAppRefused = Schema.Struct({
  ...DeviceRefused.fields,
  cantStart: Schema.optionalKey(Schema.Literal(true)),
});
export type DeviceAppRefused = typeof DeviceAppRefused.Type;

export const DeviceAppResult = Schema.Union([
  DeviceAppSeen,
  Schema.Struct({ kind: Schema.Literal("closed") }),
  DeviceAppRefused,
]);
export type DeviceAppResult = typeof DeviceAppResult.Type;

/** Why a command can't be asked for at all, before anything else is looked at. */
export const deviceCommandProblem = (command: string): "too-large" | undefined => {
  if (command.length > DEVICE_COMMAND_MAX_BYTES) return "too-large";
  if (command.trim().length === 0 || command.includes("\0")) return "too-large";
  if (!command.isWellFormed()) return "too-large";
  return new TextEncoder().encode(command).length > DEVICE_COMMAND_MAX_BYTES
    ? "too-large"
    : undefined;
};

/** A command's timeout within the device's own bounds, whatever the request asked for. */
export const deviceTimeout = (asked: number | undefined): number => {
  const whole = asked === undefined || !Number.isFinite(asked) ? 0 : Math.floor(asked);
  return whole <= 0 ? DEVICE_TIMEOUT_DEFAULT_MS : Math.min(whole, DEVICE_TIMEOUT_MOST_MS);
};

/** `https://<server>/.well-known/gram-hosted`: where a hosted server's calls are. */
export const HOSTED_DISCOVERY_PATH = "/.well-known/gram-hosted";

const Address = Text(2048);

export const HostedDiscovery = Schema.Struct({
  version: Schema.Literal(1),
  issuer: Address,
  /** What the server calls itself. Shown as its own word. */
  name: Text(128),
  /**
   * The server's mark, shown where something of the server's is (a worker's machine there): an
   * image on its own origin, which the app fetches as an image and nothing else, or a `data:` image
   * (`hosted-logo.ts`). One Gram can't use is dropped, never the sign-in; absent, Gram draws the
   * first letter of `name`.
   */
  logo_uri: Schema.optionalKey(Schema.String),
  client_id: Schema.String.check(Schema.isPattern(/^[\x21-\x7e]{1,256}$/)),
  authorization_endpoint: Address,
  token_endpoint: Address,
  workspaces_endpoint: Address,
  devices_endpoint: Address,
  device_connect: Address,
  /**
   * Where a thread moved from this machine is brought in (`POST`, `HostedThreadImport`). Absent on
   * a server that takes none.
   */
  thread_import_endpoint: Schema.optionalKey(Address),
  /**
   * Where a thread that moved there is asked for, to bring it back to this machine (`POST`,
   * `HostedThreadExport`), and where its copy there is settled once it is here (`POST`,
   * `HostedThreadSettle`). Both or neither; absent on a server that gives none back.
   */
  thread_export_endpoint: Schema.optionalKey(Address),
  thread_settle_endpoint: Schema.optionalKey(Address),
  /**
   * Where work is sent from this machine to run there, as a new thread of a workspace (`POST`,
   * `HostedThreadStart`), and where what was sent is followed (`HostedThreadWait`), answered
   * (`HostedThreadMessage`) and stopped (`HostedThreadStop`). All four or none; absent on a server
   * that runs no work sent to it.
   */
  thread_start_endpoint: Schema.optionalKey(Address),
  thread_wait_endpoint: Schema.optionalKey(Address),
  thread_message_endpoint: Schema.optionalKey(Address),
  thread_stop_endpoint: Schema.optionalKey(Address),
  /**
   * Where this machine asks, before it sends work, whether a thread there could clone each
   * repository and push its branch (`POST`, `HostedRepositoryReach`). Absent: it isn't asked.
   */
  thread_check_endpoint: Schema.optionalKey(Address),
  /**
   * Where this machine reads (`machine_status_endpoint`) and starts (`machine_start_endpoint`) the
   * person's own machine in a workspace there, for work sent with none running (`POST`,
   * `{workspaceId}`, answered `HostedMachine`). Both or neither; absent on a server that starts no
   * machine from here.
   */
  machine_status_endpoint: Schema.optionalKey(Address),
  machine_start_endpoint: Schema.optionalKey(Address),
  /**
   * Where model calls are sent on the person's behalf, by a CLI on this machine that this machine
   * forwards with the sign-in: a provider's own path follows it (`/v1/messages`). Absent on a
   * server that takes none.
   */
  models_endpoint: Schema.optionalKey(Address),
  /**
   * Where this machine's orchestrators ask for a machine of a worker's own, with the person's
   * sign-in (`POST <it>/choices`, `/start`, `/status`, `/release`, `/stop`), and where this machine
   * carries such a machine's connection to its own Gram (`worker_machine_connect`, a WebSocket).
   * Both or neither; absent on a server that starts none for a desktop.
   */
  worker_machines_endpoint: Schema.optionalKey(Address),
  worker_machine_connect: Schema.optionalKey(Address),
  /**
   * Where this machine sends what waits on the person here (approval cards, questions, Waiting on
   * you), for the server to list with its own asks: `POST {workspaceId, batch}`, the batch the
   * event sink sends, holding only ask events, answered `{ack}`, with the person's sign-in
   * (`asks:mirror`). Absent on a server that takes none.
   */
  asks_endpoint: Schema.optionalKey(Address),
  /**
   * The companion the server keeps for the person in a workspace, with their sign-in (`companion`):
   * where this machine reads how it stands (`POST {workspaceId}`, `HostedCompanionView`) and its one
   * conversation (`POST {workspaceId, limit}`, `HostedCompanionConversation`), and sends it a
   * message as the person typed it (`POST {workspaceId, key, text, from}`; a second send of a `key`
   * is the same message). All three or none; absent on a server that keeps none.
   */
  companion_endpoint: Schema.optionalKey(Address),
  companion_conversation_endpoint: Schema.optionalKey(Address),
  companion_message_endpoint: Schema.optionalKey(Address),
  /**
   * Where the server's own site shows a workspace: this address with the workspace's id after it,
   * which the app opens in a window of its own. Absent: the window opens on the server's origin.
   */
  workspace_pages: Schema.optionalKey(Address),
  /**
   * Where the server's own site shows a workspace in a pane of the app's main window: this address
   * with the workspace's id after it, a page that mounts Gram's web app with `chrome: "pane"`, so
   * it draws no sidebar or title bar of its own. The pane is signed in as the window is, through
   * `site_session_endpoint`, and shares the window's partition. Absent: a workspace opens in a
   * window of its own, at `workspace_pages`.
   */
  workspace_pane_pages: Schema.optionalKey(Address),
  /**
   * Where the app asks for a one-time sign-in to the server's own site for a workspace's window,
   * so the window opens signed in as the app is: `POST {workspaceId}` with the person's sign-in
   * (`site:session`), answered `{url, token, token_type: "DPoP"}`. The window loads `url`, on this
   * origin, with `Authorization: DPoP <token>` and a proof of the device key for that `GET`; the
   * server signs the window in and sends it on to a page of its own. `POST <it>/end`, with the same
   * scope, ends the sign-in there and every session its windows hold, as the person signs out. Absent: the
   * window opens the page as it is.
   */
  site_session_endpoint: Schema.optionalKey(Address),
  /**
   * Where an agent's login on this computer is sent when the server's site asks and the person
   * confirms (`HostedSiteBridge.sendAgentLogin`). Off the origin, discovery is refused; an attempt
   * address whose slot can't be filled is dropped, not the sign-in.
   */
  agent_login_endpoints: Schema.optionalKey(AgentLogins.HostedAgentLoginEndpoints),
  /**
   * Where the app reads who its sign-in is for, to name them before it sends anything of theirs
   * there: `GET` with the sign-in (`workspaces`), answered `HostedAccount`. Absent: no agent's
   * login is sent.
   */
  account_endpoint: Schema.optionalKey(Address),
});
export type HostedDiscovery = typeof HostedDiscovery.Type;

export { hostedOrigin } from "./hosted-origin.ts";

export type HostedDiscoveryChecked =
  | { readonly ok: true; readonly discovery: HostedDiscovery }
  | { readonly ok: false; readonly why: string };

/**
 * A discovery document a server at `origin` answered with, or why it is refused: its issuer must
 * be that origin and every address must be on it, `https:` for calls and `wss:` for the dial
 * (`http:` and `ws:` on loopback).
 */
export const checkHostedDiscovery = (origin: string, document: unknown): HostedDiscoveryChecked => {
  const decoded = Schema.decodeUnknownOption(HostedDiscovery)(document);
  if (decoded._tag === "None")
    return { ok: false, why: "The server's answer isn't one Gram reads." };
  const discovery = decoded.value;
  if (hostedOrigin(origin) !== origin)
    return { ok: false, why: "The address isn't one Gram uses." };
  if (discovery.issuer !== origin)
    return { ok: false, why: "The server names another address as its own." };
  const secure = origin.startsWith("https:");
  const on = (address: string, protocol: string): boolean => {
    try {
      const url = new URL(address);
      return (
        url.href === address &&
        url.search === "" &&
        url.hash === "" &&
        !address.includes("?") &&
        !address.includes("#") &&
        url.protocol === protocol &&
        url.host === new URL(origin).host &&
        url.username === "" &&
        url.password === ""
      );
    } catch {
      return false;
    }
  };
  const calls = [
    discovery.authorization_endpoint,
    discovery.token_endpoint,
    discovery.workspaces_endpoint,
    discovery.devices_endpoint,
    ...(discovery.thread_import_endpoint === undefined ? [] : [discovery.thread_import_endpoint]),
    ...(discovery.thread_export_endpoint === undefined ? [] : [discovery.thread_export_endpoint]),
    ...(discovery.thread_settle_endpoint === undefined ? [] : [discovery.thread_settle_endpoint]),
    ...[
      discovery.thread_start_endpoint,
      discovery.thread_wait_endpoint,
      discovery.thread_message_endpoint,
      discovery.thread_stop_endpoint,
      discovery.thread_check_endpoint,
      discovery.machine_status_endpoint,
      discovery.machine_start_endpoint,
      discovery.models_endpoint,
      discovery.worker_machines_endpoint,
      discovery.asks_endpoint,
      discovery.companion_endpoint,
      discovery.companion_conversation_endpoint,
      discovery.companion_message_endpoint,
      discovery.workspace_pages,
      discovery.workspace_pane_pages,
      discovery.site_session_endpoint,
      discovery.account_endpoint,
    ].filter((address) => address !== undefined),
    ...AgentLogins.agentLoginAddresses(discovery.agent_login_endpoints),
  ];
  if (!calls.every((address) => on(address, secure ? "https:" : "http:")))
    return { ok: false, why: "The server sends Gram to another address." };
  if (!on(discovery.device_connect, secure ? "wss:" : "ws:"))
    return { ok: false, why: "The server sends Gram to another address." };
  if (
    discovery.worker_machine_connect !== undefined &&
    !on(discovery.worker_machine_connect, secure ? "wss:" : "ws:")
  )
    return { ok: false, why: "The server sends Gram to another address." };
  const { logo_uri, agent_login_endpoints: logins, ...rest } = discovery;
  const call = (address: string) => on(address, secure ? "https:" : "http:");
  const logo =
    logo_uri !== undefined && (call(logo_uri) || hostedLogoFromData(logo_uri) !== undefined);
  const kept = { ...rest, ...AgentLogins.agentLoginsKept(origin, logins, call) };
  return { ok: true, discovery: logo ? { ...kept, logo_uri } : kept };
};

/** An organisation's policy for lending to a workspace, as the server will enforce it. */
export const HostedDevicePolicy = Schema.Literals(["off", "read", "on"]);
export type HostedDevicePolicy = typeof HostedDevicePolicy.Type;

/** A workspace on a hosted server, as its `workspaces_endpoint` lists it. All the server's word. */
export const HostedWorkspace = Schema.Struct({
  id: Id,
  name: Text(128),
  organisation: Text(128),
  role: Text(64),
  devices: HostedDevicePolicy,
});
export type HostedWorkspace = typeof HostedWorkspace.Type;

/** The workspaces endpoint's answer. */
export const HostedWorkspaces = Schema.Array(HostedWorkspace).check(Schema.isMaxLength(500));

/**
 * `POST thread_import_endpoint`: a thread this machine exported (`ThreadBundle`), into a workspace
 * the person picked there, and the name the server shows as where it came from.
 */
export interface HostedThreadImport {
  readonly workspaceId: string;
  readonly bundle: unknown;
  readonly from: string;
}

/** Its answer: the thread there, what to tell the person, and where to open it when the server says. */
export const HostedThreadImported = Schema.Struct({
  threadId: Id,
  notes: Schema.optionalKey(Schema.Array(Text(1000)).check(Schema.isMaxLength(20))),
  url: Schema.optionalKey(Address),
});
export type HostedThreadImported = typeof HostedThreadImported.Type;

/** `POST thread_export_endpoint`: a thread of a workspace there, to bring back to this machine. */
export interface HostedThreadExport {
  readonly workspaceId: string;
  readonly threadId: string;
}

/** Its answer: the thread as a bundle, which this machine's own server reads and checks. */
export const HostedThreadExported = Schema.Struct({ bundle: Schema.Unknown });

/** `POST thread_settle_endpoint`: the thread is here now, so its copy there becomes read-only. */
export interface HostedThreadSettle {
  readonly workspaceId: string;
  readonly threadId: string;
  /** The bundle's `exportedAt`: a thread that carried on there since stays as it is. */
  readonly exportedAt: number;
  /** This machine's name, as the copy there says where it went. */
  readonly to: string;
}

/** A thread's id there, as Gram names one in its calls back: no path, no space. */
export const HOSTED_THREAD_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

/**
 * How a hosted Gram that runs no work itself begins its refusal of work for a person with no
 * machine running (`host/headless.ts`): a send that started their machine sends again on it.
 */
export const NO_MACHINE_RUNNING = "You have no machine running";

/**
 * How a hosted Gram begins its refusal to open the orchestrator of a workspace whose own machine
 * isn't running (`embedding/workspace-machines.ts`): the app starts it as the person, then opens it
 * again.
 */
export const WORKSPACE_MACHINE_NOT_RUNNING = "This workspace's machine isn't running";

/**
 * The person's own machine in a workspace there, as `machine_status_endpoint` and
 * `machine_start_endpoint` answer: where it stands (`none` when they have none, `running` once it
 * runs) and whether a start of it is under way. Read leniently: a phase Gram doesn't know is the
 * server's word, shown as it is. All the server's word.
 */
export const HostedMachine = Schema.Struct({
  phase: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40)),
  starting: Schema.optionalKey(Schema.Boolean),
});
export type HostedMachine = typeof HostedMachine.Type;

/** Whether work sent there now has a machine to run on: it runs, and no start is under way. */
export const hostedMachineReady = (machine: HostedMachine): boolean =>
  machine.phase === "running" && machine.starting !== true;

/** Whether the machine won't come up without another start: none, stopped, or failed. */
export const hostedMachineDown = (machine: HostedMachine): boolean =>
  machine.starting !== true && ["none", "stopping", "stopped", "failed"].includes(machine.phase);

/**
 * `POST thread_start_endpoint`: work sent from this machine, as a new thread of a workspace there,
 * in the repositories it names (`owner/name` or a git URL, the main one first). `clientKey` names
 * the send: sent again, the server answers the thread it made, so a retry starts one.
 */
export interface HostedThreadStart {
  readonly workspaceId: string;
  readonly repositories: readonly string[];
  readonly text: string;
  readonly title?: string;
  readonly branch?: string;
  readonly clientKey: string;
}

/** Its answer: the thread there, and the branch its work is on. */
export const HostedThreadStarted = Schema.Struct({
  threadId: Schema.String.check(Schema.isPattern(HOSTED_THREAD_ID)),
  branch: Schema.optionalKey(Text(200)),
});
export type HostedThreadStarted = typeof HostedThreadStarted.Type;

const MessageRef = Schema.String.check(Schema.isPattern(/^[\x21-\x7e]{1,200}$/));

/**
 * `POST thread_wait_endpoint`: waits, at most `timeoutSeconds` (20 at most), for a thread sent from
 * here to reply (`reply`), stop working (`idle`), wait on a person (`waiting`) or say anything
 * (`message`), after the message `after`.
 */
export interface HostedThreadWait {
  readonly workspaceId: string;
  readonly threadId: string;
  readonly after?: string;
  readonly until?: "reply" | "idle" | "waiting" | "message";
  readonly timeoutSeconds?: number;
}

/** Where a thread there stands: `waiting` is waiting on a person there. All the server's word. */
export const HOSTED_THREAD_STATES = ["running", "waiting", "done", "failed", "stopped"] as const;
const isHostedThreadState = (state: string): state is HostedThreadState =>
  HOSTED_THREAD_STATES.some((each) => each === state);
export type HostedThreadState = (typeof HOSTED_THREAD_STATES)[number];

const cut = (most: number) =>
  Schema.String.pipe(
    Schema.decodeTo(Schema.String, {
      decode: SchemaGetter.transform((text: string) => [...text].slice(0, most).join("")),
      encode: SchemaGetter.transform((value) => value),
    }),
  );

/**
 * Its answer: whether it happened, the last message to wait after, its last reply, and the thread.
 * Read leniently, so a long reply or a state Gram doesn't know never stops it following the thread:
 * words are cut to length, and a state it doesn't know reads as `running`.
 */
export const HostedThreadWaited = Schema.Struct({
  happened: Schema.Boolean,
  latest: Schema.optionalKey(MessageRef),
  reply: Schema.optionalKey(cut(8000)),
  thread: Schema.Struct({
    title: cut(200),
    state: Schema.String.pipe(
      Schema.decodeTo(Schema.Literals(HOSTED_THREAD_STATES), {
        decode: SchemaGetter.transform((state: string) =>
          isHostedThreadState(state) ? state : "running",
        ),
        encode: SchemaGetter.transform((value) => value),
      }),
    ),
    working: Schema.Boolean,
  }),
});
export type HostedThreadWaited = typeof HostedThreadWaited.Type;

/**
 * `POST thread_message_endpoint`: a message into a thread sent from here, as the person typed it.
 * `queue` waits for a running turn to end; `interrupt` stops it and answers this.
 */
export interface HostedThreadMessage {
  readonly workspaceId: string;
  readonly threadId: string;
  readonly text: string;
  readonly mode?: "queue" | "steer" | "interrupt";
  readonly clientKey: string;
}

/** Its answer: whether it waits behind a running turn, and the message a wait for its reply starts after. */
export const HostedThreadMessaged = Schema.Struct({
  queued: Schema.optionalKey(Schema.Boolean),
  after: Schema.optionalKey(MessageRef),
});
export type HostedThreadMessaged = typeof HostedThreadMessaged.Type;

/** `POST thread_stop_endpoint`: stops the turn a thread sent from here is working on. It stays. */
export interface HostedThreadStop {
  readonly workspaceId: string;
  readonly threadId: string;
}

/** `POST devices_endpoint/challenge`'s answer: something new to sign, for this person alone. */
export const HostedDeviceChallenge = Schema.Struct({
  challenge: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{22,128}$/)),
});

/** `POST devices_endpoint`'s answer: the id the server derived from the key. */
export const HostedDeviceRegistered = Schema.Struct({ deviceId: DeviceId });

/**
 * A token endpoint's answer, as Gram reads it: OAuth's fields, and `sub`, the person's subject
 * id, which Gram's protocol adds so a device knows whom it signs for. `organization`, where a
 * server gives it: the organisation the grant is for, so what is made under one sign-in is told
 * apart from the same person's in another (`WorkerMachineServer.account`).
 */
export const HostedTokenAnswer = Schema.Struct({
  access_token: Schema.String.check(Schema.isPattern(/^[\x21-\x7e]{1,4096}$/)),
  token_type: Schema.String.check(Schema.isMaxLength(32)),
  expires_in: Schema.Number.check(Schema.isFinite()),
  refresh_token: Schema.optional(Schema.String.check(Schema.isPattern(/^[\x21-\x7e]{1,4096}$/))),
  scope: Schema.optional(Schema.String.check(Schema.isMaxLength(1024))),
  sub: Id,
  organization: Schema.optional(Id),
});
export type HostedTokenAnswer = typeof HostedTokenAnswer.Type;

/** A hosted workspace this machine may send work to: signed in, not paused, and its server runs it. */
export interface SentWorkTarget {
  readonly origin: string;
  /** What the server calls itself, as the app shows it. */
  readonly server: string;
  readonly workspaceId: string;
  readonly workspace: string;
  readonly organisation: string;
}

/** The work an orchestrator sends, as the app passes it on. */
export interface SentWorkBrief {
  readonly repositories: readonly string[];
  readonly text: string;
  readonly title?: string;
  readonly branch?: string;
  readonly clientKey: string;
}

/** Whether a thread there could clone each repository and push its branch, as the server says. */
export const HostedRepositoryReach = Schema.Struct({
  connected: Schema.Boolean,
  items: Schema.Array(
    Schema.Struct({
      repository: Schema.String.check(Schema.isMaxLength(512)),
      reach: Schema.Literals(["yes", "no", "unknown"]),
      reason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
    }),
  ).check(Schema.isMaxLength(8)),
  /**
   * The model a thread started in that workspace now would open on, when the server could say:
   * what a sent worker runs on. Absent from a server that doesn't, or while it can't tell.
   */
  model: Schema.optionalKey(
    Schema.Struct({
      agent: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40)),
      model: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    }),
  ),
});
export type HostedRepositoryReach = typeof HostedRepositoryReach.Type;

export type SentWorkOp =
  | { readonly op: "targets" }
  | {
      readonly op: "check";
      readonly origin: string;
      readonly workspaceId: string;
      readonly repositories: readonly string[];
    }
  | {
      readonly op: "send";
      readonly origin: string;
      readonly workspaceId: string;
      readonly work: SentWorkBrief;
    }
  | {
      readonly op: "wait";
      readonly origin: string;
      readonly workspaceId: string;
      readonly threadId: string;
      readonly after?: string;
      readonly until?: "reply" | "idle" | "waiting" | "message";
      readonly timeoutSeconds?: number;
    }
  | {
      readonly op: "message";
      readonly origin: string;
      readonly workspaceId: string;
      readonly threadId: string;
      readonly text: string;
      readonly clientKey: string;
      readonly mode?: "queue" | "steer" | "interrupt";
    }
  | {
      readonly op: "stop";
      readonly origin: string;
      readonly workspaceId: string;
      readonly threadId: string;
    }
  | {
      /** The person's own machine there: read, or started unless it runs. Never stopped. */
      readonly op: "machine";
      readonly origin: string;
      readonly workspaceId: string;
      readonly action: "get" | "start";
    };

export type SentWorkRequestMessage = {
  readonly type: "work.request";
  readonly id: string;
} & SentWorkOp;

/** Each op's answer. `unknown`: no clear answer, so the call may be made again with its key. */
export type SentWorkResult =
  | { readonly ok: true; readonly targets: ReadonlyArray<SentWorkTarget> }
  | { readonly ok: true; readonly reach: HostedRepositoryReach }
  | { readonly ok: true; readonly threadId: string; readonly branch?: string }
  | { readonly ok: true; readonly waited: HostedThreadWaited }
  | { readonly ok: true; readonly queued: boolean; readonly after?: string }
  | { readonly ok: true; readonly machine: HostedMachine | "unoffered" }
  | { readonly ok: true }
  | { readonly ok: false; readonly why: string; readonly unknown?: true };

export interface SentWorkResponseMessage {
  readonly type: "work.response";
  readonly id: string;
  readonly result: SentWorkResult;
}

/** The server a worker machine may be asked of: signed in, not paused, and it starts them. */
export interface WorkerMachineServer {
  readonly origin: string;
  /** What the server calls itself, as the app shows it. */
  readonly server: string;
  /** The server's mark as Gram keeps it (`hostedLogoOf`), where it gave one the app could read. */
  readonly logo?: string;
  /**
   * An opaque mark of the sign-in machines are asked for under there (who the person is on that
   * server, as the app hashes it). What is made under one sign-in is acted on only under it.
   */
  readonly account?: string;
  /**
   * The marks this same sign-in had before `account` (one of its own, until a renewal named its
   * organisation): what was made under them is this sign-in's, and is moved to `account`.
   */
  readonly formerAccounts?: ReadonlyArray<string>;
}

/**
 * One signed-in server's sign-in as worker machines carry it: its mark, and the marks it had
 * before, whose machines and stops are moved to it. Told for every sign-in, paused or not.
 */
export interface WorkerMachineMarks {
  readonly origin: string;
  readonly account: string;
  readonly formerAccounts: ReadonlyArray<string>;
}

/**
 * How long a worker machine's `start` may wait for the hosting server's answer: it may make the
 * machine before it answers, which a large machine, another processor or an environment of the
 * person's own takes far longer over than the fifteen seconds any other call is given.
 */
export const WORKER_MACHINE_START_WAIT_MS = 90_000;

export type WorkerMachineOp =
  | { readonly op: "server" }
  | { readonly op: "marks" }
  | {
      readonly op: "call";
      readonly origin: string;
      readonly call: WorkerMachineCall;
      readonly body: Readonly<Record<string, unknown>>;
      /**
       * The latest time (milliseconds since the epoch) the app may send it: past it, after a
       * token renewal say, it isn't sent at all. A stop carries one, so a stop that comes late
       * can never land after the time its sender held the name for.
       */
      readonly sendBy?: number;
      /**
       * Sent only with a token already held, never renewing one: for what this machine's server asks
       * by itself, which should not keep a hosting server up that nobody uses.
       */
      readonly ifHeld?: boolean;
      /**
       * The sign-in it is for (`WorkerMachineServer.account`): signed in there as someone else,
       * the app sends nothing and says so.
       */
      readonly account?: string;
    }
  | {
      readonly op: "relay";
      readonly origin: string;
      readonly name: string;
      readonly account?: string;
    }
  | { readonly op: "unrelay"; readonly name: string }
  | {
      readonly op: "relays";
      readonly machines: ReadonlyArray<{
        readonly origin: string;
        readonly name: string;
        readonly account?: string;
      }>;
      readonly fresh?: true;
    };

export type WorkerMachineRequestMessage = {
  readonly type: "machines.request";
  readonly id: string;
} & WorkerMachineOp;

/**
 * Each op's answer. `server` answers the server, or none with why; `marks`, every sign-in's marks;
 * `call`, the server's status and body (at most 256 KiB, read as JSON, `undefined` when it isn't);
 * `signIn`: the person must sign in to it again first.
 */
export type WorkerMachineResult =
  | { readonly ok: true; readonly server?: WorkerMachineServer; readonly why?: string }
  | { readonly ok: true; readonly marks: ReadonlyArray<WorkerMachineMarks> }
  | { readonly ok: true; readonly status: number; readonly body: unknown }
  | { readonly ok: true }
  | { readonly ok: false; readonly why: string; readonly signIn?: true };

export interface WorkerMachineResponseMessage {
  readonly type: "machines.response";
  readonly id: string;
  readonly result: WorkerMachineResult;
}

/**
 * The app's word to this machine's server that its sign-ins changed (one signed in or out, a
 * pause, a new mark): the server asks for every sign-in's marks again (`marks`).
 */
export interface WorkerMachineSignInsMessage {
  readonly type: "machines.signins";
}

/**
 * A relayed connection's messages. The app says a host dialled (`dial`, with the headers the host
 * signed its dial with, as the server relayed them), then each frame, and its end; the server sends
 * frames back and may end it. `conn` names one connection, made by the app.
 */
export type WorkerMachineRelayMessage =
  | {
      readonly type: "machines.relay.dial";
      readonly conn: string;
      readonly origin: string;
      readonly name: string;
      readonly headers: Readonly<Record<string, string>>;
    }
  | {
      readonly type: "machines.relay.frame";
      readonly conn: string;
      readonly data: string | Uint8Array;
    }
  | {
      readonly type: "machines.relay.end";
      readonly conn: string;
      readonly code?: number;
      readonly reason?: string;
    };

const RelayHeader = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512));

/**
 * The first frame the relay sends the app: the headers the host signed its dial with, exactly
 * these four, which this machine's server checks against the host's key.
 */
export const RelayDialFrame = Schema.Struct({
  dial: Schema.Struct({
    headers: Schema.Struct({
      "x-gram-host-id": RelayHeader,
      "x-gram-host-time": RelayHeader,
      "x-gram-host-nonce": RelayHeader,
      "x-gram-host-signature": RelayHeader,
    }),
  }),
});
export type RelayDialFrame = typeof RelayDialFrame.Type;
