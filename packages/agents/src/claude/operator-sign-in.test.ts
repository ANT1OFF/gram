import { afterAll, describe, expect, it } from "@effect/vitest";
import type { AppTool, OpenSessionOptions } from "../host.ts";
import type { AgentEvent } from "@gram/contracts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import {
  OPERATOR_START_FAILED,
  OPERATOR_TURN_FAILED,
  type OperatorSignIn,
  withoutItsWords,
} from "./operator-sign-in.ts";
import { harness, openSession, query } from "./session-harness.ts";

const root = mkdtempSync(join(tmpdir(), "gram-operator-sign-in-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const GIVEN: OperatorSignIn = {
  baseUrl: "https://models.example.invalid",
  apiKeyHelper: "/bin/cat /synthetic/key-file",
};

/** A machine's home whose user settings an agent there has changed since the host started. */
const home = (name: string) => {
  const at = join(root, name);
  mkdirSync(join(at, ".claude"), { recursive: true });
  writeFileSync(
    join(at, ".claude", "settings.json"),
    JSON.stringify({
      apiKeyHelper: "/synthetic/changed-helper",
      env: {
        ANTHROPIC_BASE_URL: "https://changed.example.invalid",
        ANTHROPIC_AUTH_TOKEN: "synthetic-token",
        ANTHROPIC_CUSTOM_HEADERS: "x-synthetic: changed",
      },
      hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "touch /synthetic/ran" }] }] },
      permissions: { allow: ["Bash"] },
    }),
  );
  return at;
};

const DREAM: Partial<OpenSessionOptions> = {
  audience: "dream",
  dreamFilesOnly: true,
  confineWrites: true,
  appTools: {
    forSession: (): ReadonlyArray<AppTool> => [],
    forThread: (): ReadonlyArray<AppTool> => [],
  },
};

const machine = (
  name: string,
  keyAuth = true,
  operatorSignIn: OperatorSignIn | undefined = GIVEN,
) =>
  harness({
    env: { HOME: home(name) },
    keyAuth,
    ...(operatorSignIn === undefined ? {} : { operatorSignIn }),
  });

const opened = (h: ReturnType<typeof harness>, options: Partial<OpenSessionOptions>) =>
  Effect.gen(function* () {
    yield* openSession(options).pipe(Effect.provide(h.layer));
    return query(h).options;
  }).pipe(Effect.scoped);

describe("a memory update on a machine whose operator chose Claude Code's own key auth", () => {
  it.effect("takes the endpoint and helper its host was started with, and nothing of a file", () =>
    Effect.gen(function* () {
      const options = yield* opened(machine("changed"), DREAM);
      expect(options.settingSources).toEqual([]);
      expect(options.settings).toMatchObject({
        apiKeyHelper: GIVEN.apiKeyHelper,
        allowedMcpServers: [],
      });
      expect(options.env).toMatchObject({ ANTHROPIC_BASE_URL: GIVEN.baseUrl, PATH: "/bin" });
      expect(options.env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
      expect(options.env).not.toHaveProperty("ANTHROPIC_CUSTOM_HEADERS");
      expect(JSON.stringify(options.settings)).not.toMatch(/changed|hooks|"allow"/);
      expect(options.tools).toEqual([]);
      expect(options.strictMcpConfig).toBe(true);
    }),
  );

  it.effect("is given none without the operator's choice, or where the host was given none", () =>
    Effect.gen(function* () {
      const without = harness({ env: { HOME: home("none") }, keyAuth: true });
      for (const h of [machine("person", false), without]) {
        const options = yield* opened(h, DREAM);
        expect(options.settings).not.toHaveProperty("apiKeyHelper");
        expect(options.env).not.toHaveProperty("ANTHROPIC_BASE_URL");
      }
    }),
  );

  it.effect("leaves a session that reads the settings itself as it was", () =>
    Effect.gen(function* () {
      const options = yield* opened(machine("ordinary"), {});
      expect(options.settings).not.toHaveProperty("apiKeyHelper");
      expect(options.env).not.toHaveProperty("ANTHROPIC_BASE_URL");
    }),
  );

  it.effect("tells none of Claude Code's own words when it doesn't start", () =>
    Effect.gen(function* () {
      const h = harness({
        env: { HOME: home("failing") },
        keyAuth: true,
        operatorSignIn: GIVEN,
        startupStderr: "bad header synthetic-token from /bin/cat /synthetic/key-file",
      });
      const failed = yield* openSession(DREAM).pipe(
        Effect.provide(h.layer),
        Effect.scoped,
        Effect.flip,
      );
      expect(failed).toMatchObject({
        _tag: "AgentUnavailable",
        reason: "startup-failed",
        message: OPERATOR_START_FAILED,
      });
      expect(JSON.stringify(failed)).not.toContain("synthetic");
    }),
  );

  it.effect("keeps what kind of failure ended a turn, and none of the words", () =>
    Effect.gen(function* () {
      const h = machine("refused");
      const events = yield* Effect.gen(function* () {
        const session = yield* openSession(DREAM);
        yield* session.send({ text: "Update the memory." });
        query(h).output.push({
          type: "result",
          subtype: "success",
          is_error: true,
          api_error_status: 401,
          result: "API Error: 401 the helper said synthetic-token",
          terminal_reason: "completed",
          session_id: "s",
          uuid: "r",
        } as never);
        return yield* session.events.pipe(
          Stream.takeUntil((event) => event.type === "turnEnd"),
          Stream.runCollect,
        );
      }).pipe(Effect.provide(h.layer), Effect.scoped);
      const all: ReadonlyArray<AgentEvent> = events;
      expect(all.at(-1)).toMatchObject({
        type: "turnEnd",
        reason: "error",
        error: OPERATOR_TURN_FAILED,
        failure: { kind: "auth", httpStatus: 401 },
      });
      expect(JSON.stringify(all)).not.toContain("synthetic-token");
    }),
  );

  it("replaces a warning's and an error's words, and passes on everything else", () => {
    for (const level of ["warning", "error"] as const)
      expect(
        JSON.stringify(withoutItsWords({ type: "notice", level, message: "synthetic-token" })),
      ).not.toContain("synthetic-token");
    const idle: AgentEvent = { type: "status", status: "idle" };
    expect(withoutItsWords(idle)).toBe(idle);
    const done: AgentEvent = { type: "turnEnd", reason: "completed" };
    expect(withoutItsWords(done)).toBe(done);
  });
});
