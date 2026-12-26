import type { OrchestratorLedger, ProjectId, RequestId, ThreadId } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { createMockApi } from "./mock";
import { groupByFeature, mockWorkerState } from "./mock-orchestration";

const states = (ledger: OrchestratorLedger) =>
  Object.fromEntries(ledger.features.flatMap((f) => f.workers).map((w) => [w.threadId, w.state]));

describe("MockApi orchestration", () => {
  it("saves, pauses and budgets a workspace, and rejects what the server would", async () => {
    const api = createMockApi({ speed: 0, autoplay: false });
    const projectIds = ["p-api" as ProjectId, "p-web" as ProjectId] as const;
    await expect(
      api.saveWorkspace({ name: "x", projectIds, homeProjectId: "p-docs" as ProjectId }),
    ).rejects.toMatchObject({ _tag: "InvalidState" });
    await expect(
      api.saveWorkspace({
        name: "x",
        projectIds: ["p-gone" as ProjectId],
        homeProjectId: "p-gone" as ProjectId,
      }),
    ).rejects.toMatchObject({ _tag: "NotFound", entity: "project" });

    const saved = await api.saveWorkspace({
      name: "platform",
      projectIds,
      homeProjectId: "p-web" as ProjectId,
    });
    const id = saved.workspace.id;
    await expect(
      api.saveWorkspace({ name: " PLATFORM ", projectIds, homeProjectId: projectIds[0] }),
    ).rejects.toMatchObject({
      _tag: "InvalidState",
      message: "A workspace with that name already exists.",
    });
    expect(
      (
        await api.saveWorkspace({
          id,
          name: " PLATFORM ",
          projectIds,
          homeProjectId: projectIds[0],
        })
      ).workspace.name,
    ).toBe("PLATFORM");
    const renamed = await api.saveWorkspace({
      id,
      name: "platform-2",
      projectIds,
      homeProjectId: "p-api" as ProjectId,
    });
    expect(renamed.workspace).toMatchObject({ id, name: "platform-2", homeProjectId: "p-api" });
    const given = { maxConcurrentWorkers: 3, autonomy: "publish" } as const;
    const chartered = await api.saveWorkspace({
      name: "given",
      projectIds,
      homeProjectId: "p-api" as ProjectId,
      charter: given,
    });
    expect(chartered.charter).toEqual(given);
    await expect(
      api.saveWorkspace({
        id,
        name: "x",
        projectIds,
        homeProjectId: "p-api" as ProjectId,
        charter: given,
      }),
    ).rejects.toMatchObject({ _tag: "InvalidState" });

    const paused = await api.setOrchestratorPaused(id, true);
    expect(paused.paused).toMatchObject({ reason: "user" });
    expect((await api.orchestratorLedger(id)).paused).toMatchObject({ reason: "user" });
    expect((await api.setOrchestratorPaused(id, false)).paused).toBeUndefined();

    const charter = { ...saved.charter, maxConcurrentWorkers: 2 };
    expect((await api.setOrchestratorCharter(id, charter)).charter.maxConcurrentWorkers).toBe(2);
    expect((await api.orchestratorLedger(id)).budget.maxConcurrentWorkers).toBe(2);
    expect((await api.orchestratorLedger(id)).features).toEqual([]);
  });

  it("answers many requests in one call, each in its own row", async () => {
    const api = createMockApi({ speed: 0, autoplay: false });
    const made = await api.simulateOrchestration("board");
    const allow = { kind: "approval", decision: "allow", scope: "once" } as const;
    const results = await api.respondMany([
      {
        threadId: made.waiting[0],
        requestId: `r-push-${made.waiting[0]}` as RequestId,
        answer: allow,
      },
      { threadId: made.waiting[1], requestId: "r-gone" as RequestId, answer: allow },
      {
        threadId: made.waiting[1],
        requestId: `r-push-${made.waiting[1]}` as RequestId,
        answer: allow,
      },
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, false, true]);
    expect(results[1]?.error).toContain("RequestNotFound");
    const after = states(await api.orchestratorLedger(made.workspaceId));
    expect([after[made.waiting[0]], after[made.waiting[1]]]).toEqual(["working", "working"]);
  });

  it("seeds memory with open questions, two versions and dreams, and adopts through a conflict", async () => {
    const api = createMockApi({ speed: 0, autoplay: false });
    const made = await api.simulateOrchestration("board");
    const id = made.workspaceId;
    expect((await api.listMemory(id)).map((f) => f.path)).toEqual([
      "decisions.md",
      "goals.md",
      "map.md",
      "MEMORY.md",
      "questions.md",
      "repos/api.md",
    ]);
    expect((await api.readMemory(id, "questions.md")).content).toContain("## Q3 · open");
    // An answer closes its entry and reaches the orchestrator; a closed one isn't answered twice.
    const question = "The docs repo has no preview deploy.";
    await expect(
      api.answerQuestion({ workspaceId: id, questionId: "Q3", question, answer: "Yes" }),
    ).resolves.toMatchObject({ questionId: "Q3" });
    expect((await api.readMemory(id, "questions.md")).content).toContain("## Q3 · answered ");
    await expect(
      api.answerQuestion({ workspaceId: id, questionId: "Q3", question, answer: "No" }),
    ).rejects.toMatchObject({ _tag: "InvalidState" });
    expect((await api.listMemoryVersions(id)).map((v) => [v.version, v.current])).toEqual([
      ["0001", false],
      ["0002", true],
    ]);

    await expect(api.writeMemory(id, "notes.txt", "x")).rejects.toMatchObject({
      _tag: "InvalidState",
    });
    await expect(api.writeMemory(id, "MEMORY.md", "x".repeat(8 * 1024 + 1))).rejects.toMatchObject({
      _tag: "InvalidState",
    });
    expect(await api.writeMemory(id, "repos/web.md", "# web\n")).toMatchObject({
      action: "write",
      bytes: 6,
    });
    expect(await api.deleteMemory(id, "repos/web.md")).toMatchObject({ action: "delete" });

    const dreams = await api.listDreams(id);
    expect(dreams.map((d) => [d.kind, d.status])).toEqual([
      ["import", "running"],
      ["dream", "completed"],
      ["dream", "failed"],
      ["dream", "completed"],
    ]);
    const completed = dreams[1]!;
    await expect(api.startDream(id, { kind: "dream" })).rejects.toMatchObject({
      _tag: "InvalidState",
    });
    await expect(api.discardDream(dreams[0]!.id)).rejects.toMatchObject({ _tag: "InvalidState" });
    expect((await api.cancelDream(dreams[0]!.id)).status).toBe("canceled");

    const review = await api.reviewDream(completed.id);
    expect(review.files.map((f) => [f.path, f.status])).toEqual([
      ["conventions.md", "added"],
      ["decisions.md", "conflict"],
      ["goals.md", "unchanged"],
      ["map.md", "changed"],
      ["repos/docs-notes.md", "removed"],
    ]);
    expect(review.files[1]?.current).toContain("Queue consumers retry");
    const seen = { basedOn: review.memoryVersion, outputDigest: review.outputDigest };
    await expect(api.adoptDream(completed.id, seen)).rejects.toMatchObject({
      _tag: "InvalidState",
    });
    // A restore in between means the review no longer describes what would be adopted.
    await api.restoreMemory(id, "0001");
    await expect(
      api.adoptDream(completed.id, { ...seen, resolutions: { "decisions.md": "current" } }),
    ).rejects.toThrow(/Review the memory update again/);
    await api.restoreMemory(id, "0002");
    const adopted = await api.adoptDream(completed.id, {
      ...seen,
      resolutions: { "decisions.md": "current" },
    });
    expect(adopted.adoptedVersion).toBe("0003");
    expect((await api.readMemory(id, "decisions.md")).content).toContain("Queue consumers retry");
    expect((await api.listMemory(id)).map((f) => f.path)).toContain("conventions.md");
    expect((await api.listMemoryVersions(id)).at(-1)).toMatchObject({
      version: "0003",
      current: true,
    });

    const preview = await api.previewDream(id, { perRepo: 10, includeMemory: true });
    expect(preview.sources.every((source) => source.sessions <= 10)).toBe(true);
    expect(preview).toMatchObject({ worktreesCovered: 4, worktreesTotal: 4, seedFiles: 7 });
    expect(preview.notes.length).toBeGreaterThan(0);

    // A discard closes the dream's thread, as the server has to: it ran in the folder that goes.
    const closedBefore = (await api.listClosedThreads()).map((closed) => closed.thread.id);
    expect(closedBefore).not.toContain(completed.threadId);
    await api.discardDream(completed.id);
    expect((await api.listClosedThreads()).map((closed) => closed.thread.id)).toContain(
      completed.threadId,
    );
  });
});

const summary = (
  status: Parameters<typeof mockWorkerState>[0]["status"],
  parked = false,
): Parameters<typeof mockWorkerState>[0] => ({
  status,
  thread: { parked } as Parameters<typeof mockWorkerState>[0]["thread"],
});
const report = (state: "progress" | "blocked" | "question" | "done") => ({
  threadId: "t-w" as ThreadId,
  state,
  summary: "",
  at: 0,
});
const entry = (feature: string, state: "done" | "working" | "blocked", id: string) =>
  ({ feature, state, threadId: id }) as Parameters<typeof groupByFeature>[0][number];

describe("mock ledger rules", () => {
  it("derives a worker's state from its thread before its word", () => {
    expect(mockWorkerState(summary("idle"), undefined)).toBe("briefed");
    expect(mockWorkerState(summary("running"), undefined)).toBe("working");
    // A turn has run, as the server's memo records it: working, however soon the turn ended.
    expect(mockWorkerState(summary("idle"), undefined, true)).toBe("working");
    expect(mockWorkerState(summary("idle"), report("progress"))).toBe("working");
    expect(mockWorkerState(summary("idle"), report("blocked"))).toBe("blocked");
    expect(mockWorkerState(summary("needsApproval"), report("done"))).toBe("needsUser");
    expect(mockWorkerState(summary("error"), report("done"))).toBe("error");
    expect(mockWorkerState(summary("idle", true), report("done"))).toBe("archived");
    // Done where the checkout is known to have no GitHub remote is delivered, never merged.
    type Git = NonNullable<Parameters<typeof mockWorkerState>[0]["git"]>;
    const local = { ...summary("idle"), git: { repo: true } as Git };
    const hosted = { ...summary("idle"), git: { repo: true, origin: "example/api" } as Git };
    expect(mockWorkerState(local, report("done"))).toBe("delivered");
    expect(mockWorkerState(local, report("progress"))).toBe("working");
    expect(mockWorkerState(hosted, report("done"))).toBe("done");
    expect(mockWorkerState(summary("idle"), report("done"))).toBe("done");
  });

  it("groups by feature, each as far along as its slowest worker", () => {
    const groups = groupByFeature([
      entry("a", "done", "1"),
      entry("b", "done", "2"),
      entry("a", "blocked", "3"),
    ]);
    expect(groups.map((g) => [g.feature, g.state, g.workers.length])).toEqual([
      ["a", "blocked", 2],
      ["b", "done", 1],
    ]);
  });
});
