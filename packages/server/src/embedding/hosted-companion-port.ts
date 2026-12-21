import {
  HostedCompanionAccount,
  HostedCompanionConversation,
  type HostedCompanionOp,
  HostedCompanionProblem,
  type HostedCompanionRequestMessage,
  type HostedCompanionResult,
  HostedCompanionTarget,
  HostedCompanionView,
} from "@gram/contracts";
import * as Schema from "effect/Schema";
import { randomUUID } from "node:crypto";

/**
 * The desktop app, for the companion a hosted server keeps for the person: the app holds the
 * sign-in there and makes each call, and this server never sees the token.
 */
export interface HostedCompanionPort {
  readonly ask: (op: HostedCompanionOp) => Promise<HostedCompanionResult>;
}

/** Electron's `process.parentPort` as the server sees it. */
export interface CompanionMessagePort {
  postMessage(message: unknown): void;
  on(event: "message", listener: (event: { readonly data: unknown }) => void): unknown;
}

const isResponse = Schema.is(
  Schema.Struct({
    type: Schema.Literal("companion.response"),
    id: Schema.String,
    result: Schema.Union([
      Schema.Struct({
        ok: Schema.Literal(true),
        targets: Schema.Array(HostedCompanionTarget),
      }),
      Schema.Struct({
        ok: Schema.Literal(true),
        account: HostedCompanionAccount,
        view: HostedCompanionView,
        conversation: HostedCompanionConversation,
      }),
      Schema.Struct({ ok: Schema.Literal(true), sent: Schema.Literal(true) }),
      Schema.Struct({ ok: Schema.Literal(false), problem: HostedCompanionProblem }),
    ]),
  }),
);

const NO_ANSWER: HostedCompanionResult = {
  ok: false,
  problem: { kind: "offline", text: "The desktop app didn't answer." },
};

/** Requests over `port`, each answered by id, or failed after `timeoutMs`. */
export const bridgeCompanion = (
  port: CompanionMessagePort,
  timeoutMs = 60_000,
): HostedCompanionPort => {
  const pending = new Map<string, (result: HostedCompanionResult) => void>();
  port.on("message", ({ data }) => {
    if (isResponse(data)) pending.get(data.id)?.(data.result);
  });
  return {
    ask: (op) =>
      new Promise((resolve) => {
        const id = randomUUID();
        const settle = (result: HostedCompanionResult) => {
          clearTimeout(timer);
          pending.delete(id);
          resolve(result);
        };
        const timer = setTimeout(() => settle(NO_ANSWER), timeoutMs);
        pending.set(id, settle);
        const message: HostedCompanionRequestMessage = { type: "companion.request", id, ...op };
        port.postMessage(message);
      }),
  };
};

/** No desktop app: no hosted companion is in reach. */
export const NO_HOSTED_COMPANION: HostedCompanionPort = {
  ask: (op) =>
    Promise.resolve(
      op.op === "targets"
        ? { ok: true, targets: [] }
        : {
            ok: false,
            problem: {
              kind: "refused",
              text: "A hosted companion is reached only from the Gram desktop app.",
            },
          },
    ),
};

/** The desktop app's port where Electron supplied one. */
export const hostedCompanionPortHere = (): HostedCompanionPort => {
  const port = (process as { parentPort?: CompanionMessagePort }).parentPort;
  return port === undefined ? NO_HOSTED_COMPANION : bridgeCompanion(port);
};
