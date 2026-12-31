import { MessageId, ThreadId, type AgentEvent } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AcpError,
  type AcpConnection,
  type AcpReply,
  AcpTransportError,
} from "../acp/connection.ts";
import { SIGN_IN_PATTERN } from "../acp/agent.ts";
import {
  PLAN_NOT_STARTED,
  PLAN_OUTDATED,
  PLAN_REFUSED,
  PLAN_STARTING,
  withPlanStart,
} from "./plan-start.ts";
import { makeAntigravityHost } from "./session.ts";

const agent = () => {
  const answer = Promise.withResolvers<unknown>();
  let reply: ((reply: AcpReply) => void) | undefined;
  const connection: AcpConnection = {
    request: (_method, _params, onReply) => {
      reply = onReply;
      return answer.promise;
    },
    notify: () => {},
    ended: new Promise(() => {}),
    pid: 1,
    stop: async () => {},
  };
  return {
    connection,
    succeed: () => answer.resolve({ sessionId: "s" }),
    fail: (error: AcpError) => {
      reply?.({ ok: false, error });
      answer.reject(error);
    },
  };
};

describe("a Google plan the machine is making ready", () => {
  const dir = mkdtempSync(join(tmpdir(), "plan-start-"));
  const file = join(dir, "starting");
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    rmSync(file, { force: true });
  });

  it.each(["session/new", "session/prompt"])(
    "is said once while %s waits for it, and the request goes on",
    async (method) => {
      const { connection, succeed } = agent();
      const said: string[] = [];
      const asked = withPlanStart(connection, file, (each) => said.push(each)).request(method, {});
      await vi.advanceTimersByTimeAsync(5_000);
      expect(said).toEqual([]);
      writeFileSync(file, "starting");
      await vi.advanceTimersByTimeAsync(240_000);
      expect(said).toEqual([PLAN_STARTING]);
      succeed();
      await expect(asked).resolves.toEqual({ sessionId: "s" });
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  const failing = async (
    error: AcpError,
    state?: string,
    { method = "session/new", age = 0 } = {},
  ) => {
    const { connection, fail } = agent();
    const replies: AcpReply[] = [];
    const said: string[] = [];
    const asked = withPlanStart(connection, file, (each) => said.push(each))
      .request(method, {}, (reply) => replies.push(reply))
      .catch((failed: unknown) => failed);
    if (state !== undefined) writeFileSync(file, state);
    const at = (Date.now() - age) / 1_000;
    if (state !== undefined) utimesSync(file, at, at);
    if (state !== undefined) await vi.advanceTimersByTimeAsync(3_000);
    fail(error);
    const failed = await asked;
    expect(replies).toEqual([{ ok: false, error: failed }]);
    expect(vi.getTimerCount()).toBe(0);
    return { failed, said };
  };
  const OWN = new AcpError(-32603, "plan model not specified");

  it.each([
    ["late", PLAN_NOT_STARTED],
    ["refused", PLAN_REFUSED],
    ["outdated", PLAN_OUTDATED],
  ])("fails with what to do when it is %s, never read as a sign-in", async (state, sentence) => {
    const { failed, said } = await failing(OWN, state);
    expect(failed).toMatchObject({ message: sentence });
    expect(said).toEqual([]);
    expect(SIGN_IN_PATTERN.test(sentence)).toBe(false);
  });

  it.each([
    ["late", PLAN_NOT_STARTED],
    ["refused", PLAN_REFUSED],
    ["outdated", PLAN_OUTDATED],
  ])("opens no session the CLI made without the plan when it is %s", async (state, sentence) => {
    const { connection, succeed } = agent();
    const asked = withPlanStart(connection, file, () => {}).request("session/new", {});
    writeFileSync(file, state);
    succeed();
    await expect(asked).rejects.toMatchObject({ message: sentence });
    const turn = agent();
    const prompted = withPlanStart(turn.connection, file, () => {}).request("session/prompt", {});
    turn.succeed();
    await expect(prompted).resolves.toEqual({ sessionId: "s" });
  });

  it.each(["late", "refused", "outdated"])(
    "opens a session that has a model whatever another thread made of the plan: %s",
    async (state) => {
      const { connection } = agent();
      const model = { id: "model", currentValue: "m", options: [{ value: "m", name: "M" }] };
      const opened = { sessionId: "s", configOptions: [model] };
      const asked = withPlanStart(
        { ...connection, request: () => Promise.resolve(opened) },
        file,
        () => {},
      );
      writeFileSync(file, state);
      await expect(asked.request("session/new", {})).resolves.toBe(opened);
    },
  );

  it("says it wasn't ready when a turn gave up on it while it was starting", async () => {
    const error = new AcpError(-32603, "HTTP 503: login could not be made ready");
    const { failed } = await failing(error, "starting", { method: "session/prompt" });
    expect(failed).toMatchObject({ message: PLAN_NOT_STARTED });
  });

  it.each(["late", "refused", "starting"])(
    "leaves an agent that ended as it was while the plan is %s, so no steer reads as not taken",
    async (state) => {
      const ended = new AcpTransportError("agy exited: 503");
      const { failed } = await failing(ended, state, { method: "session/prompt" });
      expect(failed).toBe(ended);
    },
  );

  it("leaves a failure that has another reason, and one the plan's word is older than", async () => {
    expect((await failing(OWN)).failed).toBe(OWN);
    const limit = new AcpError(-32603, "Not logged in");
    expect((await failing(limit, "starting")).failed).toBe(limit);
    expect((await failing(OWN, "refused", { age: 5_000 })).failed).toBe(OWN);
  });

  it("watches only the requests that need the plan, and nothing on a machine without one", async () => {
    const { failed, said } = await failing(OWN, "late", { method: "session/set_mode" });
    expect([failed, said]).toEqual([OWN, []]);
    const mode = await failing(OWN, "starting", { method: "session/set_mode" });
    expect(mode.said).toEqual([]);
    const { connection } = agent();
    expect(withPlanStart(connection, undefined, () => {})).toBe(connection);
  });

  it("is said as the start's wait while a thread opens, and as a notice in an open one", async () => {
    vi.useRealTimers();
    writeFileSync(file, "starting");
    const wait = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<unknown>();
    const starts: string[] = [];
    const heard = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* makeAntigravityHost({
            binary: Effect.succeed("agy"),
            env: Effect.succeed({}),
            startingFile: file,
            newMessageId: () => MessageId.make("m1"),
            start: () => ({
              request: async (method) => {
                if (method === "session/new") await wait.promise;
                if (method === "session/prompt") return answer.promise;
                return method === "session/new" ? { sessionId: "s" } : {};
              },
              notify: () => {},
              ended: new Promise(() => {}),
              pid: 1,
              stop: async () => {},
            }),
          });
          const session = yield* host.open({
            threadId: ThreadId.make("t"),
            cwd: "/work",
            onStartWait: (message) =>
              Effect.sync(() => {
                starts.push(message);
                wait.resolve();
              }),
          });
          yield* session.send({ text: "go" });
          const events: AgentEvent[] = [];
          yield* session.events.pipe(
            Stream.tap((event) => Effect.sync(() => events.push(event))),
            Stream.takeUntil((event) => event.type === "notice"),
            Stream.runDrain,
          );
          return events;
        }),
      ),
    );
    expect(starts).toEqual([PLAN_STARTING]);
    expect(heard.filter((event) => event.type === "notice")).toEqual([
      { type: "notice", level: "info", message: PLAN_STARTING },
    ]);
  });
});
