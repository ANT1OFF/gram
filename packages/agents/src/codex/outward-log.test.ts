import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vitest";
import type { ServerRequest } from "./protocol/ServerRequest.ts";
import { gatewayModel } from "./session-fixtures.ts";
import { harness, openSession } from "./session-harness.ts";

const linesOf = (file: string): ReadonlyArray<unknown> =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line): unknown => JSON.parse(line))
    : [];

const logIn = () => join(mkdtempSync(join(tmpdir(), "gram-codex-log-")), "t.jsonl");

const pushRequest = {
  method: "item/commandExecution/requestApproval",
  id: 7,
  params: {
    kind: "command",
    threadId: "thr_1",
    turnId: "turn_9",
    itemId: "call_7",
    startedAtMs: 0,
    environmentId: "local",
    command: "git push origin feat/x",
    cwd: "/repo",
    commandActions: [{ type: "unknown", command: "git push origin feat/x" }],
    availableDecisions: ["accept", "cancel"],
  },
} as unknown as ServerRequest;

describe("Codex's outward log", () => {
  it.effect(
    "logs a command it is asked about before answering, where it asks about every one",
    () =>
      Effect.gen(function* () {
        const log = logIn();
        const h = harness({ gateReady: true });
        yield* openSession({
          codexHome: "gateway",
          model: gatewayModel,
          permissionMode: "bypassPermissions",
          outwardGate: "irreversible",
          outwardLog: log,
        }).pipe(Effect.provide(h.layer));
        expect(linesOf(log)).toEqual([expect.objectContaining({ kind: "opened", logs: true })]);
        h.push(pushRequest);
        yield* Effect.promise(() => vi.waitFor(() => expect(h.responses).toHaveLength(1)));
        expect(linesOf(log).at(-1)).toMatchObject({
          kind: "started",
          call: "call_7",
          steps: [{ doing: "push", branch: "feat/x" }],
        });
      }),
  );

  it.effect("says it doesn't see each command first where Codex runs them unasked", () =>
    Effect.gen(function* () {
      const log = logIn();
      yield* openSession({ permissionMode: "bypassPermissions", outwardLog: log }).pipe(
        Effect.provide(harness().layer),
      );
      expect(linesOf(log)).toEqual([expect.objectContaining({ kind: "opened", logs: false })]);
    }),
  );
});
