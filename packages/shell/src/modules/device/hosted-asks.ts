import type { KeyObject } from "node:crypto";

import type { HostedDiscovery, HostedWorkspace } from "@gram/contracts";
import { type AsksTarget, minimalAskBatch } from "@gram/contracts/host";
import {
  authorizedCall,
  type Failed,
  failed,
  type HostedCalls,
  type TokenKeeper,
} from "./hosted.ts";

/**
 * What the person authorized a server to be sent, in a decision the app drew: the one workspace of
 * theirs there that takes what waits on them, and the local workspaces whose asks it takes, by
 * Gram's own id with the name they had when it was chosen. Kept in the device's signed settings.
 */
export interface AsksChoice {
  /** The sign-in it was allowed under (`machineMark`): another account there allows nothing. */
  readonly mark: string;
  readonly workspaceId: string;
  readonly local: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}

/** What waits on the person here, sent only where they authorized it (`asks_endpoint`). */
export interface HostedAsks {
  /** Each server signed in to, not paused, that takes asks and that the person authorized. */
  readonly asksTargets: () => ReadonlyArray<AsksTarget>;
  /**
   * Sends one batch to `origin`'s authorized workspace with that sign-in (`asks:mirror`), rebuilt
   * from only what an ask may carry (`minimalAskBatch`) for the local workspaces authorized there.
   * Refused whole when the target isn't exactly the one authorized now, or anything in the batch
   * can't be sent as it is.
   */
  readonly sendAsks: (
    origin: string,
    workspaceId: string,
    account: string,
    batch: unknown,
  ) => Promise<{ readonly ok: true; readonly ack: number } | Failed>;
}

interface AsksServerSide {
  readonly origin: string;
  readonly discovery: HostedDiscovery;
  readonly key: KeyObject;
  readonly keeper: TokenKeeper;
  readonly limits: { readonly paused: () => boolean };
  readonly workspaces: ReadonlyArray<HostedWorkspace>;
  readonly machineMark: string | undefined;
  asks: AsksChoice | undefined;
}

/** The most local workspaces one server's asks are taken from. */
export const ASKS_LOCAL_MOST = 32;

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;

/** The person's decisions about where asks go, as the device keeps them. */
export interface AsksDecisions {
  /**
   * Only once the person said so in a decision the app drew: `origin`'s workspace `choice.workspaceId`
   * takes what waits on them in the local workspaces `choice.local`. Replaces what that server was
   * allowed before. Saved before it answers; a save that fails allows nothing.
   */
  readonly allowAsks: (
    origin: string,
    choice: Omit<AsksChoice, "mark">,
  ) => Promise<{ readonly ok: true } | Failed>;
  /** Stops sending to `origin` at once: the next batch for it is refused. */
  readonly stopAsks: (origin: string) => Promise<void>;
}

/** The decisions over the servers the device knows, kept with `save`. */
export const asksDecisions = <S extends AsksServerSide>(deps: {
  readonly known: (origin: string) => S | undefined;
  readonly save: () => Promise<void>;
  readonly changed: () => void;
}): AsksDecisions => ({
  allowAsks: async (origin, choice) => {
    const server = deps.known(origin);
    if (server === undefined || server.keeper.signedOut()) return failed("Not signed in there.");
    if (server.discovery.asks_endpoint === undefined)
      return failed("That server doesn't take what waits on you.");
    if (!server.workspaces.some((each) => each.id === choice.workspaceId))
      return failed("That workspace isn't one of yours there.");
    if (
      choice.local.length === 0 ||
      choice.local.length > ASKS_LOCAL_MOST ||
      !choice.local.every((each) => ID.test(each.id) && each.name.length <= 128)
    )
      return failed(`Choose between 1 and ${ASKS_LOCAL_MOST} of this computer's workspaces.`);
    const mark = server.machineMark;
    if (mark === undefined) return failed("Sign in to that server again first.");
    const before = server.asks;
    server.asks = {
      mark,
      workspaceId: choice.workspaceId,
      local: choice.local.map(({ id, name }) => ({ id, name: [...name].slice(0, 128).join("") })),
    };
    try {
      await deps.save();
    } catch {
      server.asks = before;
      return failed("Gram couldn't save it, so nothing is sent.");
    }
    deps.changed();
    return { ok: true };
  },
  stopAsks: async (origin) => {
    const server = deps.known(origin);
    if (server === undefined || server.asks === undefined) return;
    server.asks = undefined;
    deps.changed();
    await deps.save().catch(() => undefined);
  },
});

const ASKS_WAIT_MS = 20_000;

const targetOf = (server: AsksServerSide): AsksTarget | undefined => {
  const choice = server.asks;
  if (
    choice === undefined ||
    server.discovery.asks_endpoint === undefined ||
    server.keeper.signedOut() ||
    server.limits.paused() ||
    server.machineMark === undefined ||
    choice.mark !== server.machineMark
  )
    return undefined;
  const workspace = server.workspaces.find((each) => each.id === choice.workspaceId);
  return workspace === undefined
    ? undefined
    : {
        origin: server.origin,
        server: server.discovery.name,
        workspaceId: workspace.id,
        workspace: workspace.name,
        account: choice.mark,
        local: choice.local.map((each) => each.id),
      };
};

/** The device's ask calls over the servers it is signed in to. */
export const hostedAsks = <S extends AsksServerSide>(deps: {
  readonly servers: () => Iterable<S>;
  readonly callsOf: (server: S) => HostedCalls;
}): HostedAsks => ({
  asksTargets: () =>
    [...deps.servers()].flatMap((server) => {
      const target = targetOf(server);
      return target === undefined ? [] : [target];
    }),
  sendAsks: async (origin, workspaceId, account, batch) => {
    const server = [...deps.servers()].find((each) => each.origin === origin);
    const target = server === undefined ? undefined : targetOf(server);
    const endpoint = server?.discovery.asks_endpoint;
    if (
      server === undefined ||
      target === undefined ||
      endpoint === undefined ||
      target.workspaceId !== workspaceId ||
      target.account !== account
    )
      return failed("You haven't allowed this computer's asks to go there.");
    const sent = minimalAskBatch(batch, target.local);
    if (sent === undefined) return failed("The batch isn't one the app sends.");
    const calls = deps.callsOf(server);
    const response = await authorizedCall(
      calls.keeper,
      calls.key,
      "asks:mirror",
      calls.fetch,
      "POST",
      endpoint,
      { workspaceId, batch: sent },
      ASKS_WAIT_MS,
    );
    if ("why" in response) return response;
    if (response.status !== 200) return failed(`The server refused the asks (${response.status}).`);
    const body: unknown = await response.json().catch(() => undefined);
    const ack = typeof body === "object" && body !== null && "ack" in body ? body.ack : undefined;
    return typeof ack === "number" && Number.isInteger(ack) && ack >= 0
      ? { ok: true, ack }
      : failed("The server's answer isn't one Gram reads.");
  },
});
