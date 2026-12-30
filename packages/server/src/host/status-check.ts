import type { HostId } from "@gram/contracts";
import type { HostStatus } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import { type HostConnection, UNKNOWN_STATUS } from "./protocol.ts";

/** An online machine's connection, with what it last said it can run. */
export interface Asked {
  readonly connection: HostConnection;
  status?: { readonly status: HostStatus; readonly at: number };
  checking?: Promise<HostStatus | undefined> | undefined;
}

/** How old a status check may be before the machines page asks the machine again. */
export const SIGN_IN_FRESH_MS = 60_000;
/**
 * The same for every listing no person reads. Each check starts the machine's agents to list their
 * models, so a server that lists every minute kept idle machines at it for nothing.
 */
export const UPKEEP_FRESH_MS = 60 * 60_000;

/**
 * How old `live`'s check may be for a listing that doesn't say. A machine that was signed in is
 * taken at its word for as long as upkeep does; one that wasn't is asked again as soon as the
 * page would, since work is refused there until it says otherwise.
 */
export const freshFor = (live: Pick<Asked, "status">): number =>
  live.status?.status.claudeSignIn === "signedIn" ? UPKEEP_FRESH_MS : SIGN_IN_FRESH_MS;

/** `RemoteHosts.checkSignIn`: one check of a machine at a time, its answer kept on `online`. */
export const makeStatusCheck =
  ({
    online,
    now,
    runPromise,
  }: {
    readonly online: ReadonlyMap<string, Asked>;
    readonly now: () => number;
    readonly runPromise: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>;
  }) =>
  (id: HostId): Promise<HostStatus | undefined> => {
    const live = online.get(id);
    if (live === undefined || live.connection.gone()) return Promise.resolve(undefined);
    if (live.checking !== undefined) return live.checking;
    const check = live.connection.status ?? Effect.succeed(UNKNOWN_STATUS);
    const checking = runPromise(
      check.pipe(
        Effect.tap((status) =>
          Effect.sync(() => {
            live.status = { status, at: now() };
          }),
        ),
        Effect.tap((status) => {
          const missing = status.tools.filter((tool) => !tool.found).map((tool) => tool.tool);
          return status.claudeSignIn === "signedIn" && missing.length === 0
            ? Effect.void
            : Effect.logInfo("machines: a joined machine can't run every session").pipe(
                Effect.annotateLogs({
                  hostId: id,
                  claudeSignIn: status.claudeSignIn,
                  missing: missing.join(","),
                }),
              );
        }),
      ),
    ).finally(() => {
      if (live.checking === checking) live.checking = undefined;
    });
    live.checking = checking;
    return checking;
  };
