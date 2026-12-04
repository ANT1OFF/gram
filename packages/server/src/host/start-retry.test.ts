import { describe, expect, it } from "@effect/vitest";
import { AgentUnavailable, HostId, HostUnavailable } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { HOST_NOT_ANSWERING, type HostConnection } from "./protocol.ts";
import { APP_TOOLS_UNREACHABLE, openAfterRedial, type StartRetry } from "./start-retry.ts";

const dial = (): HostConnection => ({ gone: () => false }) as unknown as HostConnection;

/** A joined machine whose connection `redial` replaces, as when it dials in again. */
const machine = () => {
  let now: HostConnection | undefined = dial();
  return {
    retry: {
      dialed: Effect.suspend(() =>
        now === undefined
          ? Effect.fail(new HostUnavailable({ hostId: HostId.make("m-1"), message: "offline" }))
          : Effect.succeed(now),
      ),
      waitMs: 300,
      lookEvery: "10 millis",
    } satisfies StartRetry,
    redial: () => {
      now = dial();
    },
  };
};

const failure = (message: string) =>
  new AgentUnavailable({ agent: "codex", reason: "startup-failed", message });

/** An open that fails with each of `failures` in turn, then opens. */
const opens = (failures: ReadonlyArray<AgentUnavailable>, beforeFailing?: () => void) => {
  const tries = { count: 0 };
  const open = Effect.suspend(() => {
    const failed = failures[tries.count];
    tries.count += 1;
    if (failed === undefined) return Effect.succeed("opened");
    beforeFailing?.();
    return Effect.fail(failed);
  });
  return { open, tries };
};

describe("openAfterRedial", () => {
  it.live("opens once more after the machine dials in again, saying it waits meanwhile", () =>
    Effect.gen(function* () {
      const m = machine();
      const { open, tries } = opens([
        failure(`${APP_TOOLS_UNREACHABLE}: MCP error -32001: Request timed out`),
      ]);
      let waited = 0;
      const wait = Effect.sync(() => {
        waited += 1;
        setTimeout(m.redial, 30);
      });
      expect(yield* openAfterRedial(open, m.retry, "worker-1", wait)).toBe("opened");
      expect(tries.count).toBe(2);
      expect(waited).toBe(1);
    }),
  );

  it.live("doesn't open again while the machine hasn't dialed in again", () =>
    Effect.gen(function* () {
      const m = machine();
      const { open, tries } = opens([failure(HOST_NOT_ANSWERING)]);
      const exit = yield* Effect.exit(openAfterRedial(open, m.retry, "worker-1"));
      expect(tries.count).toBe(1);
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );

  it.live("tries only once more, and fails when that open fails too", () =>
    Effect.gen(function* () {
      const m = machine();
      const { open, tries } = opens(
        [failure(HOST_NOT_ANSWERING), failure(HOST_NOT_ANSWERING), failure(HOST_NOT_ANSWERING)],
        m.redial,
      );
      const exit = yield* Effect.exit(openAfterRedial(open, m.retry, "worker-1"));
      expect(tries.count).toBe(2);
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );

  it.live("doesn't try again when the machine itself refused the start", () =>
    Effect.gen(function* () {
      const m = machine();
      const { open, tries } = opens([failure("Codex isn't signed in on worker-1.")], m.redial);
      const exit = yield* Effect.exit(openAfterRedial(open, m.retry, "worker-1"));
      expect(tries.count).toBe(1);
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );
});
