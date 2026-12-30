import { describe, expect, test } from "vitest";
import { MEMBER_RPCS } from "./actor-guard.ts";
import { keepsARule, WINDOW_REFUSED_RPCS, windowRefuses } from "./window-reach.ts";

/**
 * What a window's sign-in still reaches of a member's RPCs, judged one by one. A member RPC added
 * later fails here until someone puts it in this list or refuses it a window (`window-reach.ts`).
 */
const WINDOW_OPEN = new Set([
  "agentRuntime.installState",
  "agentRuntime.list",
  "agentRuntime.watchInstall",
  "agentRuntime.watchUpdate",
  "agents.support",
  "app.handshake",
  "app.keptHost",
  "app.launchChecks",
  "app.usageOverview",
  "attachment.upload",
  "browserView.control",
  "browserView.input",
  "browserView.subscribe",
  "companion.describeSkin",
  "composer.drafts",
  "connectors.catalogue",
  "connectors.configured",
  "connectors.list",
  "docs.archive",
  "docs.archiveOlderThan",
  "docs.opened",
  "docs.restore",
  "docs.save",
  "dream.automaticStatus",
  "dream.cancel",
  "dream.discard",
  "dream.preview",
  "dream.review",
  "dream.start",
  "fs.browse",
  "fs.files",
  "fs.list",
  "fs.preview",
  "fs.resolve",
  "fs.tree",
  "fs.vocabulary",
  "git.baseStatus",
  "git.branches",
  "git.fastForward",
  "git.fetchBase",
  "git.prApplySuggestion",
  "git.prCheckDiagnostic",
  "git.prChecks",
  "git.prDetail",
  "git.prReplyThread",
  "git.prRequestRereview",
  "git.prRerunChecks",
  "git.prResolveThread",
  "git.prReview",
  "git.push",
  "git.refresh",
  "git.upstreamStatus",
  "git.upstreamSync",
  "git.verifyEvidence",
  "git.verifyState",
  "helper.presence",
  "helper.recordEvent",
  "helper.status",
  "issues.assigned",
  "labels.remove",
  "labels.upsert",
  "models.list",
  "models.suggestions",
  "openPrs.list",
  "orchestrator.archiveFeature",
  "orchestrator.cancelSwitch",
  "orchestrator.featureSummary",
  "orchestrator.open",
  "orchestrator.renameFeature",
  "orchestrator.retrySwitch",
  "orchestrator.setGroup",
  "orchestrator.setStage",
  "orchestrator.workerPacking",
  "pages.list",
  "pages.open",
  "pages.pin",
  "pages.showOffer",
  "pages.unpin",
  "palette.filters",
  "pr.bind",
  "pr.bindExtra",
  "pr.checkout",
  "pr.close",
  "pr.create",
  "pr.draft",
  "pr.hide",
  "pr.labels.add",
  "pr.labels.list",
  "pr.labels.remove",
  "pr.merge",
  "pr.mergeOptions",
  "pr.mergeReviewed",
  "pr.promote",
  "pr.ready",
  "pr.reopen",
  "pr.requestReview",
  "pr.reviewerSuggestions",
  "pr.setExtraMonitor",
  "pr.setMonitor",
  "pr.showHidden",
  "pr.status",
  "pr.unbind",
  "pr.unbindExtra",
  "pr.updateBranch",
  "profiles.list",
  "projects.add",
  "projects.clone",
  "projects.cloneSuggestions",
  "projects.forget",
  "projects.origins",
  "projects.repositories",
  "projects.scripts",
  "projects.setBookmarked",
  "question.answer",
  "request.noticeTitle",
  "request.replies",
  "reviewRequests.list",
  "reviewRequests.refresh",
  "routine.run",
  "sideChat.ask",
  "sideChat.clear",
  "sideChat.stop",
  "startFrom.issue",
  "startFrom.search",
  "task.accept",
  "task.dismiss",
  "terminal.checkShell",
  "terminal.close",
  "terminal.input",
  "terminal.list",
  "terminal.open",
  "terminal.resize",
  "terminal.subscribe",
  "thread.addDirectory",
  "thread.addWait",
  "thread.browserStatus",
  "thread.cancelLimitWait",
  "thread.cancelWake",
  "thread.catchUp",
  "thread.create",
  "thread.createFromProfile",
  "thread.detach",
  "thread.deviceAnswer",
  "thread.deviceWanted",
  "thread.fork",
  "thread.hideDoc",
  "thread.hydrate",
  "thread.interrupt",
  "thread.joinTargets",
  "thread.joinWorkspace",
  "thread.label",
  "thread.markCompleted",
  "thread.markUnread",
  "thread.messageStatus",
  "thread.pin",
  "thread.promptHistory",
  "thread.queue.edit",
  "thread.queue.remove",
  "thread.queue.reorder",
  "thread.queue.steer",
  "thread.recap",
  "thread.rename",
  "thread.resolveWait",
  "thread.respond",
  "thread.respondMany",
  "thread.restartSession",
  "thread.restoreFromBranch",
  "thread.restoreWorktree",
  "thread.resumeAfterMachineLost",
  "thread.resumeLimitWait",
  "thread.rewind",
  "thread.send",
  "thread.setBabysit",
  "thread.setBrowser",
  "thread.setMode",
  "thread.setModel",
  "thread.setPlan",
  "thread.setReviewMonitor",
  "thread.snooze",
  "thread.startFreshOn",
  "thread.startSession",
  "thread.stash.add",
  "thread.stash.list",
  "thread.stash.remove",
  "thread.stash.take",
  "thread.steer",
  "thread.stopTask",
  "thread.suggestions",
  "thread.switchAgent",
  "thread.undoTurn",
  "thread.whyStuck",
  "threads.closed.reopen",
  "threads.reorder",
  "threads.usingCheckout",
  "ui.showPanel",
  "windows.report",
  "windows.watch",
  "workerQuestion.answer",
  "workerQuestion.dismiss",
  "workspace.taskPreflight",
  "worktree.cleanUp",
  "worktree.cleanupPlan",
  "worktree.list",
  "worktree.pendingPermissions",
  "worktree.pendingPermissionsAt",
  "worktree.size",
  "worktree.status",
  "worktree.storage",
]);

/** Refused a window for some inputs only: each has its cases below. */
const BY_INPUT = new Set([
  "orchestrator.setPaused",
  "orchestrator.setFeaturePaused",
  "thread.park",
  "workspace.save",
  "orchestrator.handoff",
  "workspace.startTask",
  "thread.close",
  "worktree.remove",
]);

describe("what a window's sign-in reaches", () => {
  test("every member RPC is judged: open, refused, or refused for some inputs", () => {
    const judged = [WINDOW_OPEN, BY_INPUT, WINDOW_REFUSED_RPCS];
    expect(
      [...MEMBER_RPCS].filter((tag) => judged.filter((set) => set.has(tag)).length !== 1),
    ).toEqual([]);
    expect(
      [...WINDOW_OPEN, ...BY_INPUT, ...WINDOW_REFUSED_RPCS].filter((tag) => !MEMBER_RPCS.has(tag)),
    ).toEqual([]);
    for (const tag of WINDOW_OPEN) expect([tag, windowRefuses(tag, {})]).toEqual([tag, false]);
    for (const tag of WINDOW_REFUSED_RPCS)
      expect([tag, windowRefuses(tag, {})]).toEqual([tag, true]);
  });

  test("leaves a workspace that exists, and its orchestrator's model, as they are", () => {
    const workspaceId = "w1";
    const model = { agent: "claude", model: "m" };
    expect(windowRefuses("workspace.save", { id: workspaceId, name: "A" })).toBe(true);
    expect(windowRefuses("workspace.save", { name: "New", projectIds: [] })).toBe(false);
    expect(windowRefuses("workspace.save", { name: "New", charter: {} })).toBe(true);
    expect(windowRefuses("orchestrator.switch", { workspaceId, model })).toBe(true);
    expect(windowRefuses("orchestrator.handoff", { workspaceId, model })).toBe(true);
    expect(windowRefuses("orchestrator.handoff", { workspaceId })).toBe(false);
    expect(
      windowRefuses("workspace.startTask", { target: { workspaceId }, orchestrator: model }),
    ).toBe(true);
    expect(windowRefuses("workspace.startTask", { target: { workspaceId } })).toBe(false);
    expect(
      windowRefuses("workspace.startTask", { target: { projectId: "p1" }, orchestrator: model }),
    ).toBe(false);
  });

  test("keeps no permission rule for later sessions, and turns nothing back on", () => {
    for (const tag of ["thread.close", "worktree.remove"]) {
      expect([tag, windowRefuses(tag, { permissionRules: ["Bash(ls)"] })]).toEqual([tag, true]);
      expect([tag, windowRefuses(tag, { permissionRules: [] })]).toEqual([tag, false]);
      expect([tag, windowRefuses(tag, {})]).toEqual([tag, false]);
    }
    for (const tag of ["orchestrator.setPaused", "orchestrator.setFeaturePaused"]) {
      expect(windowRefuses(tag, { paused: false })).toBe(true);
      expect(windowRefuses(tag, { paused: true })).toBe(false);
    }
    expect(windowRefuses("thread.park", { parked: false })).toBe(true);
    expect(windowRefuses("thread.park", { parked: true })).toBe(false);
    expect(keepsARule({ kind: "approval", decision: "allow", scope: "always" })).toBe(true);
    expect(keepsARule({ kind: "approval", decision: "allow", scope: "session" })).toBe(false);
    expect(keepsARule({ kind: "approval", decision: "deny", scope: "always" })).toBe(false);
  });
});
