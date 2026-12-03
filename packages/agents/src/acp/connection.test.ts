import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";

import { connectAcp, OVERSIZED_FRAME } from "./connection.ts";

/** A stand-in agent process: what it writes to `stdout` is what Gram reads. */
const fakeChild = () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: 1,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kills: 0,
    kill(signal?: NodeJS.Signals) {
      child.kills += 1;
      child.signalCode = signal ?? "SIGTERM";
      queueMicrotask(() => child.emit("exit", null, child.signalCode));
      return true;
    },
  });
  return child;
};

const LIMIT = 200;

const open = () => {
  const child = fakeChild();
  const seen: Array<string> = [];
  const connection = connectAcp(
    child as unknown as ChildProcess,
    {
      notification: (method) => seen.push(method),
      request: () => Promise.resolve(null),
    },
    LIMIT,
  );
  return { child, seen, connection };
};

const note = (padding: number) =>
  `${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { pad: "x".repeat(padding) } })}\n`;

describe("ACP transport: a message past `frameChars` is never parsed", () => {
  it("reads a message within the limit", async () => {
    const { child, seen } = open();
    child.stdout.write(note(10));
    await new Promise((resolve) => setImmediate(resolve));
    expect(seen).toEqual(["session/update"]);
  });

  it("stops the agent at a whole line past the limit, and fails what waits on it", async () => {
    const { child, seen, connection } = open();
    const waiting = connection.request("session/prompt", {});
    child.stdout.write(note(LIMIT * 2));
    await expect(waiting).rejects.toThrow(OVERSIZED_FRAME);
    await expect(connection.ended).resolves.toBe(OVERSIZED_FRAME);
    expect(seen).toEqual([]);
    expect(child.kills).toBeGreaterThan(0);
  });

  it("stops the agent once an unfinished line passes the limit, without waiting for its end", async () => {
    const { child, seen, connection } = open();
    child.stdout.write("x".repeat(LIMIT + 1));
    await expect(connection.ended).resolves.toBe(OVERSIZED_FRAME);
    child.stdout.write(`${"y".repeat(10)}\n${note(1)}`);
    await new Promise((resolve) => setImmediate(resolve));
    expect(seen).toEqual([]);
  });
});

describe("ACP transport: the end comes first", () => {
  it("settles `ended` before failing what waits on it, so a waiter's failure always follows it", async () => {
    const { child, connection } = open();
    const order: Array<string> = [];
    void connection.ended.then(() => order.push("ended"));
    const waiting = connection.request("session/prompt", {}).catch(() => order.push("failed"));
    child.emit("exit", 1, null);
    await waiting;
    expect(order).toEqual(["ended", "failed"]);
  });
});
