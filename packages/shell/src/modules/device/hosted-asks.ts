import type { KeyObject } from "node:crypto";

import type { AsksTarget, HostedDiscovery, HostedWorkspace } from "@gram/contracts";
import {
  authorizedCall,
  type Failed,
  failed,
  type HostedCalls,
  type TokenKeeper,
} from "./hosted.ts";

/** What waits on the person here, sent to a server signed in to (`asks_endpoint`). */
export interface HostedAsks {
  /**
   * Where this computer's asks go now: the first server signed in to, not paused, that takes them
   * and lists a workspace of the person's, with the first of those; `undefined` with none.
   */
  readonly asksTarget: () => AsksTarget | undefined;
  /**
   * Sends one batch of the event sink's ask events to `origin`, into `workspaceId`, with the
   * person's sign-in (`asks:mirror`), only while that is still where they go: the server's `ack`,
   * or why not.
   */
  readonly sendAsks: (
    origin: string,
    workspaceId: string,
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
}

const ASKS_WAIT_MS = 20_000;

/** The device's ask calls over the servers it is signed in to. */
export const hostedAsks = <S extends AsksServerSide>(deps: {
  readonly servers: () => Iterable<S>;
  readonly callsOf: (server: S) => HostedCalls;
}): HostedAsks => {
  const open = () =>
    [...deps.servers()].find(
      (server) =>
        server.discovery.asks_endpoint !== undefined &&
        !server.keeper.signedOut() &&
        !server.limits.paused() &&
        server.workspaces.length > 0,
    );
  return {
    asksTarget: () => {
      const server = open();
      const workspace = server?.workspaces[0];
      return server === undefined || workspace === undefined
        ? undefined
        : {
            origin: server.origin,
            server: server.discovery.name,
            workspaceId: workspace.id,
            workspace: workspace.name,
          };
    },
    sendAsks: async (origin, workspaceId, batch) => {
      const server = open();
      const endpoint = server?.discovery.asks_endpoint;
      if (server === undefined || endpoint === undefined || server.origin !== origin)
        return failed("This computer's asks don't go to that server now.");
      if (!server.workspaces.some((each) => each.id === workspaceId))
        return failed("That workspace isn't one of yours there.");
      const calls = deps.callsOf(server);
      const response = await authorizedCall(
        calls.keeper,
        calls.key,
        "asks:mirror",
        calls.fetch,
        "POST",
        endpoint,
        { workspaceId, batch },
        ASKS_WAIT_MS,
      );
      if ("why" in response) return response;
      if (response.status !== 200)
        return failed(`The server refused the asks (${response.status}).`);
      const body: unknown = await response.json().catch(() => undefined);
      const ack = typeof body === "object" && body !== null && "ack" in body ? body.ack : undefined;
      return typeof ack === "number" && Number.isInteger(ack) && ack >= 0
        ? { ok: true, ack }
        : failed("The server's answer isn't one Gram reads.");
    },
  };
};
