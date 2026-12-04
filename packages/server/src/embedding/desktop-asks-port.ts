import type { AsksOp, AsksRequestMessage, AsksResult, AsksTarget } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { randomUUID } from "node:crypto";

/**
 * The desktop app, for this server's asks: where they go now (a hosted server the app is signed
 * in to), and one batch sent there with the person's sign-in. The server never holds the token.
 */
export interface DesktopAsksPortShape {
  readonly available: boolean;
  /** Where the person authorized asks to go now; none while nowhere is. */
  readonly targets: () => Effect.Effect<ReadonlyArray<AsksTarget>>;
  /** Sends one batch to one of those: the server's `ack`, or why not. */
  readonly send: (
    origin: string,
    workspaceId: string,
    account: string,
    batch: unknown,
  ) => Effect.Effect<
    { readonly ok: true; readonly ack: number } | { readonly ok: false; readonly why: string }
  >;
}

/** Electron's `process.parentPort` as the server sees it. */
export interface AsksMessagePort {
  postMessage(message: unknown): void;
  on(event: "message", listener: (event: { readonly data: unknown }) => void): unknown;
}

const isResponse = Schema.is(
  Schema.Struct({
    type: Schema.Literal("asks.response"),
    id: Schema.String,
    result: Schema.Struct({ ok: Schema.Boolean }),
  }),
);

const isTarget: (target: unknown) => target is AsksTarget = Schema.is(
  Schema.Struct({
    origin: Schema.String,
    server: Schema.String,
    workspaceId: Schema.String,
    workspace: Schema.String,
    account: Schema.String,
    local: Schema.Array(Schema.String),
  }),
);

const NO_ANSWER = "The desktop app didn't answer.";

/** Requests over `port`, each answered by id, or failed after `timeoutMs`. */
export const bridgeAsks = (port: AsksMessagePort, timeoutMs = 30_000): DesktopAsksPortShape => {
  const pending = new Map<string, (result: AsksResult) => void>();
  port.on("message", ({ data }) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the app answers `AsksResult`; each use reads it field by field
    if (isResponse(data)) pending.get(data.id)?.(data.result as AsksResult);
  });
  const ask = (op: AsksOp): Effect.Effect<AsksResult> =>
    Effect.callback<AsksResult>((resume) => {
      const id = randomUUID();
      const timer = setTimeout(() => settle({ ok: false, why: NO_ANSWER }), timeoutMs);
      function settle(result: AsksResult) {
        clearTimeout(timer);
        pending.delete(id);
        resume(Effect.succeed(result));
      }
      pending.set(id, settle);
      const message: AsksRequestMessage = { type: "asks.request", id, ...op };
      port.postMessage(message);
      return Effect.sync(() => {
        clearTimeout(timer);
        pending.delete(id);
      });
    });
  return {
    available: true,
    targets: () =>
      ask({ op: "targets" }).pipe(
        Effect.map((result) =>
          result.ok && "targets" in result && Array.isArray(result.targets)
            ? result.targets.filter(isTarget)
            : [],
        ),
      ),
    send: (origin, workspaceId, account, batch) =>
      ask({ op: "send", origin, workspaceId, account, batch }).pipe(
        Effect.map((result) =>
          result.ok && "ack" in result && typeof result.ack === "number"
            ? { ok: true as const, ack: result.ack }
            : {
                ok: false as const,
                why: result.ok
                  ? "The desktop app's answer isn't one the server reads."
                  : result.why,
              },
        ),
      ),
  };
};

/** The desktop app's port where Electron supplied one, else `undefined`. */
export const desktopAsksPortHere = (): DesktopAsksPortShape | undefined => {
  const port = (process as { parentPort?: AsksMessagePort }).parentPort;
  return port === undefined ? undefined : bridgeAsks(port);
};
