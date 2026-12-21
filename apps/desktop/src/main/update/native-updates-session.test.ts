import { expect, it } from "vitest";

import { createNativeUpdates } from "./native-updates.ts";
import { UpdateTeardownRefused } from "./shutdown.ts";

it("tells the user which session kept it from restarting, and logs no title", async () => {
  const progress: string[] = [];
  const messages: Array<string | null> = [];
  const logs: string[] = [];
  const updates = createNativeUpdates({
    port: {
      useFeed: () => {},
      check: async () => ({ version: "0.1.0-rc.18", notes: "", date: "2026-10-16T10:00:00.000Z" }),
      download: async () => "/cache/update.zip",
      stage: async () => {},
      pendingInstall: async () => false,
      disarm: async () => true,
      quitAndInstall: () => {},
    },
    currentVersion: "0.1.0-rc.17",
    canInstall: true,
    readPrefs: async () => ({ channel: "prerelease" }),
    timersAllowed: false,
    verifyDownload: async () => ({
      path: "/private/candidate.zip",
      size: 1,
      sha256: "sha",
      sha512: "sha",
      deliver: async () => {},
      intact: async () => true,
      close: async () => {},
    }),
    stopForUpdate: async () => {
      throw new UpdateTeardownRefused(
        "The Claude Code session of thread t1 was still in a turn when it was stopped.",
        { path: "refused", reason: "agents" },
        { how: "midTurn", threadId: "t1", title: "Fix the test" },
      );
    },
    transaction: (work) => work(new AbortController().signal),
    recover: async () => undefined,
    armQuit: () => {},
    disarmQuit: () => {},
    ordinaryQuit: () => {},
    exit: () => {},
    hideWindows: () => () => {},
    progress: (detail) => progress.push(detail),
    record: { read: async () => undefined, write: async () => {}, remove: async () => {} },
    logHint: "",
    judge: () => ({ kind: "stale" }),
    broadcast: (state) => messages.push(state.message),
    log: (_level, message) => logs.push(message),
  });
  await updates.start();
  await updates.check("prerelease", true);
  await updates.download();

  const why = "the Claude Code session in “Fix the test” was still in a turn when it was stopped";
  expect((await updates.install("0.1.0-rc.18")).message).toBe(
    `Didn't restart: ${why}. Nothing was installed.`,
  );
  expect(progress).toContain(`T${why.slice(1)}. Trying once more…`);
  expect(messages).toContain(`Restarting once more: ${why}.`);
  expect(logs.filter((line) => line.includes("thread t1"))).toHaveLength(2);
  expect(logs.join("\n")).not.toContain("Fix the test");
});
