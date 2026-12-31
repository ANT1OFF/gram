import type { KeyObject } from "node:crypto";
import {
  type DeviceId,
  type HostedDiscovery,
  type HostedWorkspace,
  runsSentWork,
} from "@gram/contracts";
import type * as Scope from "effect/Scope";
import type { GateFolder } from "./gate.ts";
import type { GrantLedger } from "./grants.ts";
import type { HostedDeviceState, LendingState, LendingUnavailable } from "./hosted-device-state.ts";
import { givesThreads, type TokenKeeper } from "./hosted.ts";
import type { AppHost, GateApp } from "./app-use.ts";
import { capabilitiesOf, hostOf } from "./hosted-device-parts.ts";
import type { AsksChoice } from "./hosted-asks.ts";
import type { LentWorkspace, ServerLending } from "./lending.ts";
import type { AskLimits } from "./limits.ts";
import type { DeviceSettings } from "./settings.ts";

/**
 * What the device keeps of each server it is signed in to, how that is saved, and how the windows
 * see it: the records `hosted-device.ts` works on, apart from what it does with them.
 */

export type KeptFolder = GateFolder & { readonly born: string | undefined };

export interface Lent {
  state: LendingState | "saving";
  readonly folders: Map<string, KeptFolder>;
  readOnly: boolean;
}

export type SavedServer = DeviceSettings["servers"][number];

const WORKSPACE_NAMES_THE_SETTINGS_KEEP = 64;

export interface Server {
  readonly origin: string;
  readonly discovery: HostedDiscovery;
  readonly key: KeyObject;
  readonly deviceId: DeviceId;
  readonly deviceRegistered: boolean;
  readonly keeper: TokenKeeper;
  machineMark: string | undefined;
  formerMarks: ReadonlyArray<string>;
  readonly limits: AskLimits;
  readonly grants: GrantLedger;
  workspaces: ReadonlyArray<HostedWorkspace>;
  /** Its workspaces' names as last listed, kept while a listing fails. */
  listed: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** Whether its workspaces show in the sidebar; the person's choice, on unless turned off. */
  sidebar: boolean;
  asks: AsksChoice | undefined;
  readonly lent: Map<string, Lent>;
  readonly connected: Set<string>;
  lending?: ServerLending | undefined;
  starting?: Promise<void> | undefined;
  scope?: Scope.Closeable | undefined;
  problem?: string | undefined;
  /** The last listing was refused, not only failed. */
  refused?: true | undefined;
}

/** A server saved but not signed in to now: its sign-in couldn't be restored at start. */
export interface Retained {
  readonly saved: SavedServer;
  readonly problem: string;
  /** No sign-in was kept for it: it ended, and only signing in again helps. */
  readonly ended?: true;
}

export const signedInAfresh = ({ asks: _allowedBefore, ...kept }: SavedServer): SavedServer => kept;

/** The names a listing gives the sidebar, as many as the settings keep. */
export const listedOf = (
  workspaces: ReadonlyArray<HostedWorkspace>,
): ReadonlyArray<{ readonly id: string; readonly name: string }> =>
  workspaces.slice(0, WORKSPACE_NAMES_THE_SETTINGS_KEEP).map(({ id, name }) => ({ id, name }));

const sidebarSaved = (shown: boolean, listed: SavedServer["listed"]) => ({
  ...(shown ? {} : { sidebar: "hidden" as const }),
  ...(listed === undefined || listed.length === 0 ? {} : { listed }),
});

export const savedOf = (server: Server): SavedServer => ({
  origin: server.origin,
  paused: server.limits.paused(),
  ...(server.asks === undefined ? {} : { asks: server.asks }),
  ...sidebarSaved(server.sidebar, server.listed),
  workspaces: [...server.lent.entries()].map(([id, lent]) => ({
    id,
    readOnly: lent.readOnly,
    folders: [...lent.folders.entries()].map(([fid, folder]) => ({
      id: fid,
      label: folder.label,
      path: folder.path,
      device: folder.device,
      inode: folder.inode,
      ...(folder.born === undefined ? {} : { born: folder.born }),
      fullEnvironment: false,
    })),
  })),
});

/** Whether what is at a lent folder's path now is that folder, not one made anew or put in its place. */
export const isSameFolder = (
  lent: KeptFolder,
  now: Pick<KeptFolder, "device" | "inode" | "born">,
): boolean =>
  lent.born !== undefined &&
  now.device === lent.device &&
  now.inode === lent.inode &&
  now.born === lent.born;

/** The apps the person lends to a workspace, whatever its policy. */
export const lentAppsOf = (server: Server, workspace: string, apps: AppHost | undefined) =>
  apps?.lent(server.origin, workspace) ?? new Map<string, GateApp>();

/** What is lent on a server now, and what the organisation lets it be used for. */
export const lentNowOf = (
  server: Server,
  apps: AppHost | undefined,
): ReadonlyArray<LentWorkspace> =>
  [...server.lent.entries()]
    .filter(([, lent]) => lent.state === "on")
    .map(([id, lent]) => {
      const policy = server.workspaces.find((workspace) => workspace.id === id)?.devices;
      return {
        id,
        folders: lent.folders,
        capabilities: capabilitiesOf(policy, lent.readOnly),
        ...(policy === "on" && apps !== undefined ? { apps: lentAppsOf(server, id, apps) } : {}),
      };
    });

/** A retained server's saved record with the sidebar shown or not. */
export const savedWithSidebar = (saved: SavedServer, shown: boolean): SavedServer => {
  const { sidebar: _was, listed, ...rest } = saved;
  return { ...rest, ...sidebarSaved(shown, listed) };
};

/** What the windows see: each server signed in to, then each one only saved. */
export const viewOf = (
  servers: Iterable<Server>,
  retained: Iterable<Retained>,
  unavailable: LendingUnavailable | undefined,
): HostedDeviceState => ({
  ...(unavailable === undefined ? {} : { unavailable }),
  servers: [
    ...[...servers].map((server) => ({
      origin: server.origin,
      name: server.discovery.name,
      signedIn: !server.keeper.signedOut(),
      ...(server.keeper.signedOut() ? { ended: true as const } : {}),
      paused: server.limits.paused(),
      takesThreads: server.discovery.thread_import_endpoint !== undefined,
      givesThreads: givesThreads(server.discovery),
      runsWork: runsSentWork(server.discovery),
      takesAsks: server.discovery.asks_endpoint !== undefined,
      ...(server.asks === undefined ? {} : { asks: server.asks }),
      ...(server.problem === undefined ? {} : { problem: server.problem }),
      ...(server.refused === undefined ? {} : { refused: server.refused }),
      sidebar: server.sidebar,
      panes: server.discovery.workspace_pane_pages !== undefined,
      listed: server.listed,
      workspaces: server.workspaces.map((workspace) => {
        const lent = server.lent.get(workspace.id);
        return {
          id: workspace.id,
          name: workspace.name,
          organisation: workspace.organisation,
          policy: workspace.devices,
          lending: lent === undefined || lent.state === "saving" ? "off" : lent.state,
          readOnly: lent?.readOnly ?? false,
          folders: [...(lent?.folders ?? new Map<string, KeptFolder>()).entries()].map(
            ([id, folder]) => ({ id, label: folder.label, path: folder.path }),
          ),
          connected: server.connected.has(workspace.id),
        };
      }),
    })),
    ...[...retained].map((kept) => ({
      origin: kept.saved.origin,
      name: hostOf(kept.saved.origin),
      signedIn: false,
      ...(kept.ended === true ? { ended: true as const } : {}),
      paused: kept.saved.paused,
      takesThreads: false,
      givesThreads: false,
      runsWork: false,
      problem: kept.problem,
      sidebar: kept.saved.sidebar !== "hidden",
      listed: kept.saved.listed ?? [],
      workspaces: [],
    })),
  ],
});
