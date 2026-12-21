import type { ChildProcess } from "node:child_process";

import { spawnServe, stopChild } from "../child-process.ts";
import { ACP_LIMITS } from "./bounds.ts";
import * as Predicate from "effect/Predicate";

/** A JSON-RPC error an ACP agent answered with. */
export class AcpError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "AcpError";
    this.code = code;
    this.data = data;
  }
}

/**
 * A request the agent never answered because its process or pipe went away (it exited, didn't
 * start, or was stopped). Unlike any other `AcpError`, nothing says whether the agent acted on it.
 */
export class AcpTransportError extends AcpError {
  constructor(message: string) {
    super(-32000, message);
  }
}

/** The agent's answer to one request. */
export type AcpReply =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: AcpError };

/** What the agent sends that isn't an answer: a notification, or a request the client answers. */
export interface AcpHandlers {
  readonly notification: (method: string, params: Readonly<Record<string, unknown>>) => void;
  /** Resolves with the result, or rejects with an `AcpError` to answer with an error. */
  readonly request: (method: string, params: Readonly<Record<string, unknown>>) => Promise<unknown>;
}

/** One ACP agent process over stdio, newline-delimited JSON-RPC 2.0 both ways. */
export interface AcpConnection {
  /**
   * Sends a request. `onReply`, where the transport supports it, hears the agent's answer (a result
   * or an error) as it arrives: synchronously, in wire order with the agent's notifications and
   * requests, before the promise settles. A request the process ended under has no answer: only its
   * promise fails, with `AcpTransportError`, after `ended` settles.
   */
  request(
    method: string,
    params: Record<string, unknown>,
    onReply?: (reply: AcpReply) => void,
  ): Promise<unknown>;
  notify(method: string, params: Record<string, unknown>): void;
  /**
   * Settles with why the process ended, once it has, before any request waiting on it fails, so
   * whoever hears of the end hears of it first.
   */
  readonly ended: Promise<string>;
  /** The process exited on its own with success (code 0), rather than being stopped or failing. */
  readonly exitedCleanly?: () => boolean;
  readonly pid: number | undefined;
  stop(): Promise<void>;
}

const STDERR_TAIL = 2_000;

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  Predicate.isObject(value) ? value : {};

/** What ends an agent that sends a message past `ACP_LIMITS.frameChars`. */
export const OVERSIZED_FRAME =
  "The agent sent a message larger than Gram reads, so Gram stopped it.";

/**
 * Wires JSON-RPC over an already started child's stdio. A message longer than `frameChars` is
 * never parsed: the agent is stopped, and every request waiting on it fails.
 */
export const connectAcp = (
  child: ChildProcess,
  handlers: AcpHandlers,
  frameChars: number = ACP_LIMITS.frameChars,
): AcpConnection => {
  let next = 0;
  const waiting = new Map<
    number | string,
    {
      readonly reject: (error: AcpError) => void;
      readonly answered: (reply: AcpReply) => void;
    }
  >();
  let stderr = "";
  let clean = false;
  let gone: string | undefined;
  const write = (message: Record<string, unknown>) => {
    if (gone !== undefined || child.stdin === null || child.stdin.destroyed) return;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };

  const onMessage = (message: Readonly<Record<string, unknown>>) => {
    const method = message["method"];
    const id = message["id"];
    if (typeof method === "string") {
      const params = record(message["params"]);
      if (id === undefined || id === null) {
        handlers.notification(method, params);
        return;
      }
      void handlers.request(method, params).then(
        (result) => write({ id, result: result ?? null }),
        (error: unknown) =>
          write({
            id,
            error:
              error instanceof AcpError
                ? { code: error.code, message: error.message }
                : { code: -32603, message: error instanceof Error ? error.message : String(error) },
          }),
      );
      return;
    }
    if (typeof id !== "number" && typeof id !== "string") return;
    const pending = waiting.get(id);
    if (pending === undefined) return;
    waiting.delete(id);
    const error = message["error"];
    if (error !== undefined && error !== null) {
      const body = record(error);
      pending.answered({
        ok: false,
        error: new AcpError(
          typeof body["code"] === "number" ? body["code"] : -32603,
          typeof body["message"] === "string" ? body["message"] : "The agent refused the request",
          body["data"],
        ),
      });
    } else pending.answered({ ok: true, result: message["result"] });
  };

  let buffer = "";
  let refuse: ((reason: string) => void) | undefined;
  const oversized = () => {
    buffer = "";
    refuse?.(OVERSIZED_FRAME);
    void stopChild(child);
  };
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (data: string) => {
    if (gone !== undefined) return;
    buffer += data;
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      if (newline > frameChars) return oversized();
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (line === "") continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      onMessage(record(parsed));
      if (gone !== undefined) return;
    }
    if (buffer.length > frameChars) oversized();
  });
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (data: string) => {
    stderr = (stderr + data).slice(-STDERR_TAIL);
  });

  const ended = new Promise<string>((resolve) => {
    const finish = (reason: string) => {
      if (gone !== undefined) return;
      gone = reason;
      resolve(reason);
      for (const pending of waiting.values()) pending.reject(new AcpTransportError(reason));
      waiting.clear();
    };
    refuse = finish;
    child.once("error", (error) => finish(`The agent didn't start: ${error.message}`));
    child.once("exit", (code, signal) => {
      clean = gone === undefined && code === 0 && signal === null;
      const tail = stderr.trim().split("\n").at(-1)?.trim();
      finish(
        `The agent exited (${signal ?? `code ${code}`})${tail === undefined || tail === "" ? "" : `: ${tail}`}`,
      );
    });
  });

  return {
    request: (method, params, onReply) =>
      new Promise<unknown>((resolve, reject) => {
        if (gone !== undefined) return reject(new AcpTransportError(gone));
        const id = ++next;
        waiting.set(id, {
          reject,
          answered: (reply) => {
            onReply?.(reply);
            if (reply.ok) resolve(reply.result);
            else reject(reply.error);
          },
        });
        write({ id, method, params });
      }),
    notify: (method, params) => write({ method, params }),
    ended,
    exitedCleanly: () => clean,
    pid: child.pid,
    stop: () => stopChild(child),
  };
};

export interface StartAcpAgent {
  readonly binary: string;
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly handlers: AcpHandlers;
}

/** Starts an ACP agent and connects to it. */
export const startAcpAgent = (input: StartAcpAgent): AcpConnection =>
  connectAcp(
    spawnServe(input.binary, input.args, input.env, { stdin: "pipe", cwd: input.cwd }),
    input.handlers,
  );
