import type {
  DeviceAllowedAs,
  DeviceAppResult,
  DeviceApproval,
  DeviceCapability,
  DeviceExecEvent,
  DeviceListResult,
  DeviceReadResult,
  CommandDisplay,
} from "@gram/contracts";
import type { AppHost, AppPayload, GateApp } from "./app-use.ts";
import type { AllowedBeforehand } from "./beforehand.ts";
import type { LentFolder } from "./folders.ts";
import type { GrantLedger } from "./grants.ts";
import type { AskLimits } from "./limits.ts";
import type { DeviceLogEntry } from "./log.ts";
import type { RequestBy } from "./request-by.ts";
import type { runCommand } from "./runner.ts";

export type FolderRequest = RequestBy & { readonly folderId: string };

export type ExecPayload = FolderRequest & {
  readonly cwd?: string;
  readonly command: string;
  readonly timeoutMs?: number;
  readonly reason?: string;
};
export type ListPayload = FolderRequest & { readonly path: string; readonly limit: number };
export type ReadPayload = FolderRequest & { readonly path: string; readonly maxBytes: number };

/** A lent folder as the gate holds it: where it is, and the label the server knows it by. */
export interface GateFolder extends LentFolder {
  readonly label: string;
}

/** What the ask window is opened with. Everything the person needs, and nothing to answer with. */
export interface AskRequest {
  readonly approval: DeviceApproval;
  /** What the window must hand back with an allow: the hash of what it showed. */
  readonly hash: string;
  /** The folder's label, or the names of the apps. */
  readonly folderLabel: string;
  /** The command as it must be drawn; for a read or listing, the path; for apps, their names. */
  readonly display: CommandDisplay;
  /** The server's word, shown as such. */
  readonly thread: { readonly id: string; readonly title: string };
  readonly actorName: string;
  readonly reason?: string;
  /** Another person wrote in the thread, or the server can't tell who wrote part of it. */
  readonly othersWrote: boolean;
  /** With `othersWrote`: it is known that another person did. */
  readonly anotherPerson?: boolean;
  /** The server shows it as a row of the thread, whose page can keep a place for the ask. */
  readonly inChat?: boolean;
  /**
   * When the person wrote to the thread from this machine: the grant, which the device vouches for.
   * Zero without one, as from a worker's thread.
   */
  readonly grantIssuedAt: number;
  /** For a read: the file's size. */
  readonly size?: number;
  /**
   * For apps: how many, when a yes to them ends at the latest, whether it ends with the task, and
   * the names of those that can run any command.
   */
  readonly use?: {
    readonly apps: number;
    readonly until: number;
    readonly task: boolean;
    readonly commands?: ReadonlyArray<string>;
  };
}

/** `as`: how it is allowed, where that isn't this one yes alone. */
export type AskAnswer =
  | {
      readonly allowed: true;
      readonly hash: string;
      readonly as?: Exclude<DeviceAllowedAs, "once">;
    }
  | { readonly allowed: false };

export interface DeviceGateOptions {
  /** The hosted server's origin and the workspace this connection lends to. */
  readonly origin: string;
  readonly workspace: string;
  /** The signed-in person's subject id. A request acting for anyone else is refused. */
  readonly personId: string;
  /** The folders lent to this workspace now, by id. */
  readonly folders: () => ReadonlyMap<string, GateFolder>;
  /** The apps lent to this workspace now, by id, and what drives them. None when left out. */
  readonly apps?: {
    readonly lent: () => ReadonlyMap<string, GateApp>;
    readonly host: Pick<AppHost, "open">;
    /** Called as a thread's use of apps ends. */
    readonly over?: () => void;
  };
  /** What the workspace's policy allows now: `exec` is left out when it is read only. */
  readonly capabilities: () => ReadonlyArray<DeviceCapability>;
  /** The person is at the machine, unlocked, and lending is on. */
  readonly present: () => boolean;
  /**
   * As `present`, however long since the person touched the machine: what a step in an app they
   * said yes to needs. `present` when left out.
   */
  readonly unlocked?: () => boolean;
  /** The machine is awake and lending is on, whether the person is there or not. */
  readonly awake?: () => boolean;
  /** What the person allowed beforehand. Left out, they are always asked. */
  readonly beforehand?: Pick<AllowedBeforehand, "allow">;
  readonly grants: GrantLedger;
  /** The limits for this server, shared by every workspace on it. */
  readonly limits: AskLimits;
  /**
   * Shows the ask in a window the main process owns and answers with what the person chose.
   * `withdrawn` aborts when the server takes the request back, it times out or lending stops:
   * the window then shows it as withdrawn, and the answer is ignored. `asking` is called as the
   * person is asked, and not where the app answers for them.
   */
  readonly ask: (
    request: AskRequest,
    withdrawn: AbortSignal,
    asking: () => void,
  ) => Promise<AskAnswer>;
  /** The environment a command gets, already filtered, and the values to redact. */
  readonly environment: () => {
    readonly env: Readonly<Record<string, string>>;
    readonly secrets: ReadonlyArray<string>;
  };
  readonly log: (entry: DeviceLogEntry) => Promise<unknown>;
  readonly now: () => number;
  readonly askWaitMs?: number;
  readonly run?: typeof runCommand;
  /** A clock that only goes forward, for how often refusals are logged. */
  readonly elapsed?: () => number;
}

export interface DeviceGate {
  /**
   * Each call may pass `left`, which aborts when that caller stops listening. A request several
   * calls joined is taken back only when the last of them has left.
   */
  readonly exec: (
    payload: ExecPayload,
    emit: (event: DeviceExecEvent) => void,
    left?: AbortSignal,
  ) => Promise<void>;
  readonly list: (payload: ListPayload, left?: AbortSignal) => Promise<DeviceListResult>;
  readonly read: (payload: ReadPayload, left?: AbortSignal) => Promise<DeviceReadResult>;
  /** A step in a lent app: the person is asked as the thread opens it. */
  readonly app: (payload: AppPayload, left?: AbortSignal) => Promise<DeviceAppResult>;
  /** Whether a thread is using an app now. */
  readonly usingAnApp: () => boolean;
  /**
   * Whether the person is asked about a request, once they are, or once it is over without. An id
   * that never comes answers no.
   */
  readonly asked: (requestId: string, left?: AbortSignal) => Promise<boolean>;
  /** Takes a request back. An id the gate doesn't know is already over. */
  readonly cancel: (requestId: string) => void;
  /**
   * Ends everything under way: asks are withdrawn and refused with `why`, commands stopped, apps let go. For
   * lending stopping, the machine going to sleep, a pause or a quit.
   */
  readonly stopAll: (why: "away" | "paused") => void;
  /**
   * The person stepped away: ends what needs them there. What runs under a permission from
   * beforehand goes on, and with `appsGoOn` so do the apps a thread is using and the steps in them,
   * since a yes to those lasts through a still mouse but not a lock.
   */
  readonly stepAway: (keeps: { readonly appsGoOn: boolean }) => void;
  /** Settles when every request under way has its answer. */
  readonly idle: () => Promise<void>;
}
