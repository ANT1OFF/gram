import { expect, it } from "@effect/vitest";
import type { ThreadSummary, WorkerJob } from "@gram/contracts";
import { lightSummary, LIST_TEXT_CHARS } from "./light-thread.ts";

const job = (fields: Partial<WorkerJob>): WorkerJob => ({
  id: "j-1",
  label: "tests",
  host: "w-1",
  startedAt: 1,
  state: "exited",
  code: 0,
  tail: "",
  ...fields,
});
const hook = (log: string) => ({
  checkout: "/repo",
  kind: "setup",
  generation: "g",
  result: { status: "passed", durationMs: 29_000, log },
});
const summary = (thread: object) =>
  ({
    status: "cold",
    pendingRequests: [{ id: "r-1", input: "x".repeat(9_000) }],
    queue: [],
    thread: { id: "t-1", title: "Tests", ...thread },
  }) as unknown as ThreadSummary;

it("carries of a job its last line and a short command, and says that the rest is missing", () => {
  const long = job({
    command: "bun run test " + "x".repeat(8_000),
    tail: `${"a\n".repeat(2_000)}31 passed\n`,
  });
  const short = job({ id: "j-2", command: "ls", tail: "one\ntwo" });
  const given = summary({
    jobs: [long, short],
    worktreeHooks: [hook("+ typescript\n".repeat(200))],
  });
  const light = lightSummary(given);
  const { command: _long, ...rest } = long;
  expect(light).toEqual({
    ...given,
    light: true,
    thread: {
      ...given.thread,
      jobs: [{ ...rest, tail: "31 passed" }, short],
      worktreeHooks: [hook("")],
    },
  });
});

it("bounds a last line that is long itself", () => {
  const given = summary({ jobs: [job({ tail: "y".repeat(4_096) })] });
  expect(lightSummary(given).thread.jobs?.[0]?.tail).toHaveLength(LIST_TEXT_CHARS);
});

it("leaves a thread with nothing long as it is, what waits on the person whole", () => {
  const given = summary({ jobs: [job({ tail: "ok" })], worktreeHooks: [hook("done")] });
  expect(lightSummary(given)).toBe(given);
  expect(lightSummary(summary({}))).not.toHaveProperty("light");
});

it("leaves long instructions out of the list and keeps the profile for existing windows", () => {
  const profile = {
    charter: "x".repeat(7_900),
    models: ["allowed"],
    autonomy: "supervised",
    replies: "sent",
  };
  const full = summary({ profile });
  const listed = lightSummary(full);
  expect(listed.light).toBe(true);
  expect(listed.thread.profile).toEqual({ ...profile, charter: "" });
  expect(full.thread.profile?.charter).toHaveLength(7_900);
  expect(JSON.stringify(full).length - JSON.stringify(listed).length).toBeGreaterThan(7_800);
  const short = summary({ profile: { charter: "Short" } });
  expect(lightSummary(short)).toBe(short);
});
