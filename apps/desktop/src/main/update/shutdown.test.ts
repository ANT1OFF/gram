import { describe, expect, it } from "vitest";
import type { UpdateTeardown } from "@gram/contracts";
import type { StopOutcome, UpdateStopReport } from "../server-host.ts";
import { stopForUpdate, UpdateTeardownRefused } from "./shutdown.ts";

describe("update shutdown refusal", () => {
  it("accepts only completed orderly shutdown", async () => {
    const reasons: string[] = [];
    const stopped: UpdateTeardown[] = [];
    await stopForUpdate(
      {
        stop: async (reason) => {
          reasons.push(reason);
          return "exited";
        },
        updateStop: () => ({ outcome: "exited" }),
      },
      (teardown) => stopped.push(teardown),
    );
    expect(reasons).toEqual(["update"]);
    expect(stopped).toEqual([{ path: "clean" }]);
  });

  it.each<StopOutcome>(["failed", "unconfirmed", "forced", "lingering", "survived", "unverified"])(
    "explains cancellation before replacement after %s",
    async (outcome) => {
      const stopped: UpdateTeardown[] = [];
      const stop = stopForUpdate(
        { stop: async () => outcome, updateStop: () => ({ outcome }) },
        (teardown) => stopped.push(teardown),
      );
      await expect(stop).rejects.toThrow(
        /Update cancelled before app replacement\..*Gram remains on the running version/,
      );
      await expect(stop).rejects.toBeInstanceOf(UpdateTeardownRefused);
      expect(stopped).toEqual([]);
    },
  );

  it.each([
    ["sessions", "Agent sessions did not stop and save their state in time."],
    [
      "agents",
      "An agent process (a Claude Code session or the Codex app-server) did not exit cleanly when stopped.",
    ],
    ["database", "The database could not be closed or sealed with nothing writing to it."],
  ] as const)(
    "names the failed %s essential in the refusal and its receipt",
    async (failed, why) => {
      const report: UpdateStopReport = { outcome: "forced", failed };
      const error = await stopForUpdate({
        stop: async () => "forced",
        updateStop: () => report,
      }).catch((refused: unknown) => refused);
      expect(error).toBeInstanceOf(UpdateTeardownRefused);
      expect((error as UpdateTeardownRefused).message).toContain(`replacement. ${why}`);
      expect((error as UpdateTeardownRefused).teardown).toEqual({
        path: "refused",
        reason: failed,
      });
    },
  );

  it.each([
    [{ how: "midTurn", code: 143 }, "was still in a turn when it was stopped", " (exit code 143)"],
    [{ how: "signalled", code: 143 }, "was cut off before it closed by itself", " (exit code 143)"],
    [{ how: "signalled" }, "was cut off before it closed by itself", ""],
    [{ how: "code", code: 3 }, "exited with an error (code 3)", ""],
    [{ how: "running" }, "didn't close in time", ""],
  ] as const)("names the session and how it ended: %o", async (ended, words, exit) => {
    const refused = async (title?: string) =>
      (await stopForUpdate({
        stop: async () => "unconfirmed",
        updateStop: () => ({
          outcome: "unconfirmed",
          failed: "agents",
          session: { threadId: "t1", ...ended, ...(title === undefined ? {} : { title }) },
        }),
      }).catch((error: unknown) => error)) as UpdateTeardownRefused;
    const named = await refused("Fix the test");
    // The title is for the user: the log and the receipt get the thread's id at most.
    expect(named.message).toBe(
      `Update cancelled before app replacement. The Claude Code session of thread t1 ${words}${exit}. Gram remains on the running version. Check shutdown diagnostics before retrying.`,
    );
    expect(named.shown).toBe(`the Claude Code session in “Fix the test” ${words}`);
    expect(named.teardown).toEqual({ path: "refused", reason: "agents" });
    expect((await refused()).shown).toBe(`a Claude Code session ${words}`);
  });

  it.each([
    ["survived", "survivor"],
    ["unverified", "unverified"],
    ["forced", "teardown"],
    ["unconfirmed", "teardown"],
  ] as const)("records a refused %s stop as %s", async (outcome, reason) => {
    const error = await stopForUpdate({
      stop: async () => outcome,
      updateStop: () => ({ outcome }),
    }).catch((refused: unknown) => refused);
    expect((error as UpdateTeardownRefused).teardown).toEqual({ path: "refused", reason });
  });
});
