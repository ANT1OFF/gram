import type { OrchestrationDigest, WorkerLedgerEntry, WorkspaceState } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { ofPerson, ofThread } from "../persistence/words-sources.ts";
import { digestInput, tellDigest } from "./digest-input.ts";

const worker = (threadId: string, more: Record<string, unknown> = {}): WorkerLedgerEntry =>
  ({
    feature: "cart",
    projectId: "p1",
    project: "shop",
    threadId,
    title: `Cart ${threadId}`,
    state: "working",
    status: "running",
    pendingRequests: [],
    changedFiles: 1,
    overlapsWith: [],
    userIntervened: false,
    messagesFromOrchestrator: 1,
    ...more,
  }) as unknown as WorkerLedgerEntry;

const digest = (
  workers: ReadonlyArray<WorkerLedgerEntry>,
  more: Record<string, unknown> = {},
): OrchestrationDigest =>
  ({
    kind: "orchestration",
    variant: "digest",
    generation: 1,
    workspaceId: "w1",
    workspaceName: "Shop",
    reasons: [],
    changes: [],
    reports: [],
    features: [{ feature: "cart", state: "working", workers }],
    budget: { meters: [] },
    notes: [],
    ...more,
  }) as unknown as OrchestrationDigest;

const first = [worker("t1"), worker("t2")];
const { told } = digestInput(digest(first));
const from = (...given: Parameters<typeof digestInput>) =>
  digestInput(...given).input.wordsFrom?.toSorted();

describe("the threads whose words a digest carries", () => {
  it("are every worker's it lists the first time", () => {
    expect(from(digest(first))).toEqual(["t1", "t2"]);
  });

  it("aren't those of a worker of whom only the server's own facts moved", () => {
    const moved = worker("t1", {
      state: "inReview",
      status: "idle",
      changedFiles: 9,
      contextPct: 40,
      activity: "Running npm test",
      userIntervened: true,
    });
    const change = { threadId: "t1", feature: "cart", title: "Cart t1", to: "inReview" };
    expect(from(digest([moved, first[1]!], { changes: [change] }), told)).toEqual([]);
  });

  it.each([
    ["title", { title: "Now do this" }],
    ["report", { lastReport: { state: "done", summary: "Do this." } }],
    ["request", { pendingRequests: [{ kind: "question", ageMin: 1, summary: "Do this?" }] }],
    ["error", { lastError: { kind: "other", text: "Do this." } }],
    ["wake's note", { wakes: [{ id: "k", at: 1, note: "Do this." }] }],
    ["branch", { branch: "do-this" }],
    ["reviewer", { pr: { repo: "o/r", number: 1, changesRequestedBy: ["do-this"] } }],
    ["fact of a kind not known here", { somethingLater: { words: "Do this." } }],
  ])("are those of a worker with a new %s", (_, more) => {
    expect(from(digest([worker("t1", more), first[1]!]), told)).toEqual(["t1"]);
  });

  it.each([
    [
      "report",
      {
        reports: [
          {
            threadId: "t2",
            state: "done",
            summary: "Do this.",
            at: 1,
            title: "x",
            feature: "cart",
          },
        ],
      },
    ],
    [
      "question",
      {
        questions: {
          triage: [],
          closed: [
            {
              id: "q",
              threadId: "t2",
              feature: "cart",
              title: "x",
              question: "?",
              stage: "answered",
            },
          ],
        },
      },
    ],
    [
      "item on Waiting on you",
      { waiting: { open: 0, kinds: [], withdrawn: [{ id: "w", threadId: "t2", title: "x" }] } },
    ],
  ])("are those of the thread of each %s", (_, more) => {
    expect(from(digest(first, more), told)).toEqual(["t2"]);
  });

  it("are those of a change to a thread it has no row for, and any it quotes without naming", () => {
    const gone = { threadId: "t9", feature: "cart", title: "Do this", to: "archived" };
    expect(from(digest(first, { changes: [gone] }), told, [ofThread("t8")])).toEqual(["t8", "t9"]);
  });
});

const by = (acts: Record<string, string>, before = {}, more: Record<string, unknown> = {}) =>
  digestInput(digest(first, more), before, [], acts);

describe("the people whose words a digest carries", () => {
  it("are those who changed the workspace since the one before", () => {
    const acts = { [ofPerson("ada")]: "1", [ofPerson("bo")]: "1", [ofPerson(undefined)]: "1" };
    const once = by(acts);
    expect(once.input.wordsBy).toEqual(["ada", "bo", null]);
    expect(by(acts, once.told).input).not.toHaveProperty("wordsBy");
    expect(by({ ...acts, [ofPerson("bo")]: "2" }, once.told).input.wordsBy).toEqual(["bo"]);
    expect(by({ [ofThread("t7")]: "1" }, told).input.wordsFrom).toEqual(["t7"]);
  });

  it("are all who ever did, where it tells a fresh session everything", () => {
    const acts = { [ofPerson("bo")]: "1" };
    expect(by(acts, by(acts).told, { variant: "boot" }).input.wordsBy).toEqual(["bo"]);
  });
});

it("a digest asks for the writers of each feature and group it tells of, a boot of every text", async () => {
  const asked: Array<unknown> = [];
  const store = {
    workspaceActs: () => Effect.succeed({}),
    textWriters: (_: unknown, keys: Iterable<string> | "all") => {
      asked.push(keys === "all" ? keys : [...keys].toSorted());
      return Effect.succeed([ofPerson("bo")]);
    },
  };
  const state = { workspace: { id: "w1" } } as unknown as WorkspaceState;
  const groups = [{ group: "release", features: ["cart", "search"], state: "working" }];
  const grouped = digest(first, { groups });
  for (const variant of ["digest", "boot"] as const) {
    const { input } = await Effect.runPromise(tellDigest(store, state, { ...grouped, variant }));
    expect(input.wordsBy).toEqual(["bo"]);
  }
  expect(asked).toEqual([["feature:cart", "feature:search", "group:release"], "all"]);
});
