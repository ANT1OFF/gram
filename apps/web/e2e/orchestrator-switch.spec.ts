import { expect, test, type Page } from "@playwright/test";
import { pressFirstWorkspaceKey } from "./thread-row";
import { openThreadMenu } from "./more-menu";

// The orchestrator continues in the other agent through the same "Continue in…" sheet as any
// thread, from its "…" menu and from Settings → Workspaces. Synthetic mock state only: both CLIs
// found and signed in, explicitly.

const bothAgents = (page: Page, holdGates = false, agents = "claude,codex") =>
  page.addInitScript(
    ({ hold, agents: installed }) => {
      sessionStorage.setItem("gram.mock.agents", installed);
      sessionStorage.setItem(
        "gram.mock.launchChecks",
        JSON.stringify({ claudeSignIn: "signedIn", codexSignIn: "signedIn", ghSignedIn: false }),
      );
      sessionStorage.setItem(
        "gram.mock.settings",
        JSON.stringify({ onboarding: { welcomeSeen: true } }),
      );
      if (hold) window.gramMockHoldGates = true;
    },
    { hold: holdGates, agents },
  );

test("Settings → Workspaces opens Continue in Codex for the orchestrator: cancel, continue, land", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await bothAgents(page, true);
  await page.goto("/settings/workspaces");
  await expect(page.getByTestId("workspace-settings")).toBeVisible();
  const made = await page.evaluate(async () => window.gramMock!.simulateOrchestration("board"));
  await page
    .getByRole("listitem", { name: "Workspace agent-platform" })
    .getByTestId("workspace-link")
    .click();
  const workspace = page.getByTestId("workspace-page");
  await expect(workspace).toBeVisible();
  const before = await page.evaluate(async (id) => {
    const api = window.gramMock!;
    const state = (await api.listWorkspaces()).find((each) => each.workspace.id === id)!;
    const thread = await api.openOrchestrator({ workspaceId: id });
    // This successful local-Codex scenario explicitly grants Full in invented state.
    await api.setOrchestratorCharter(id, { ...state.charter, autonomy: "full" });
    return { state, thread };
  }, made.workspaceId);
  await expect(workspace.getByTestId("orchestrator-current")).toContainText("Claude Code");
  const open = workspace.getByTestId("switch-orchestrator-open");
  await expect(open).toHaveText("Continue in Codex…");
  await open.click();

  const sheet = page.getByTestId("continue-in-dialog");
  await expect(sheet.getByRole("heading", { name: "Continue in Codex" })).toBeVisible();
  await expect(sheet.getByTestId("continue-in-model")).toContainText("GPT");
  await expect(sheet.getByTestId("continue-in-carries")).toHaveText(
    "A note from Claude, your last exchanges, memory, the charter and the ledger.",
  );
  await expect(sheet.getByTestId("continue-in-orchestrator")).toHaveText(
    "Workers keep their own agents, and this pick becomes the workspace's orchestrator model.",
  );
  await expect(sheet.getByTestId("continue-in-note")).toBeChecked();
  await expect(sheet.getByRole("combobox", { name: "Gateway profile" })).toHaveCount(0);
  // Unticked, the note leaves the line.
  await sheet.getByTestId("continue-in-note").uncheck();
  await expect(sheet.getByTestId("continue-in-carries")).toHaveText(
    "Your last exchanges, memory, the charter and the ledger.",
  );
  await sheet.getByTestId("continue-in-note").check();

  // Under way, the sheet says where it stands and can call it off before the old session stops.
  await sheet.getByTestId("continue-in-confirm").click();
  await expect(sheet.getByTestId("continue-in-status")).toContainText("Waiting for current work");
  await expect(workspace.getByTestId("orchestrator-current")).toContainText("Claude Code");
  await sheet.getByTestId("continue-in-cancel-switch").click();
  await expect(sheet.getByTestId("continue-in-confirm")).toBeVisible();

  await sheet.getByTestId("continue-in-confirm").click();
  await expect(sheet.getByTestId("continue-in-status")).toBeVisible();
  await page.evaluate(() => window.gramMock!.release("orchestrator-switch"));
  // Landed: the sheet closes, and the row names the new agent.
  await expect(sheet).toBeHidden();
  await expect(workspace.getByTestId("orchestrator-current")).toContainText("Codex");
  const after = await page.evaluate(async (id) => {
    const api = window.gramMock!;
    return {
      state: (await api.listWorkspaces()).find((each) => each.workspace.id === id)!,
      thread: await api.openOrchestrator({ workspaceId: id }),
    };
  }, made.workspaceId);
  expect(after.thread.id).toBe(before.thread.id);
  expect(after.thread.agentSessionId).not.toBe(before.thread.agentSessionId);
  expect(after.thread.model.agent).toBe("codex");
  // §3.5: the pick is the charter's orchestrator model now, the user's own.
  expect(after.state.charter.orchestratorModel).toEqual(after.thread.model);
  expect(after.state.charter.workerModels).toEqual(before.state.charter.workerModels);
  expect(after.state.paused).toEqual(before.state.paused);
  expect(errors).toEqual([]);
});

test("the orchestrator's ⋯ menu has Continue in Codex…, which opens the same sheet", async ({
  page,
}) => {
  await bothAgents(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/t/t-flaky");
  await page.getByLabel("Message", { exact: true }).waitFor();
  const made = await page.evaluate(() => window.gramMock!.simulateOneThread());
  await pressFirstWorkspaceKey(page);
  await expect(page).toHaveURL(new RegExp(`/t/${made.orchestratorThreadId}$`));
  const header = page.getByTestId("pane-header");
  await expect(header).toBeVisible();
  await expect(header.getByText("Switch orchestrator…")).toHaveCount(0);
  const menu = await openThreadMenu(page);
  await expect(menu.getByTestId("menu-switch-orchestrator")).toHaveCount(0);
  const item = menu.getByTestId("menu-continue-in");
  await expect(item).toHaveText("Continue in Codex…");
  await item.click();
  const sheet = page.getByTestId("continue-in-dialog");
  await expect(sheet.getByRole("heading", { name: "Continue in Codex" })).toBeVisible();
  await expect(sheet.getByTestId("continue-in-orchestrator")).toBeVisible();
  await expect(sheet.getByTestId("continue-in-confirm")).toBeEnabled();
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await expect(sheet).toBeHidden();
});

test("with only Claude installed, the orchestrator shows nothing new", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem(
      "gram.mock.launchChecks",
      JSON.stringify({
        tools: [{ tool: "claude", found: true, path: "/mock/bin/claude", version: "2.1.273" }],
        claudeSignIn: "signedIn",
        codexSignIn: "notSignedIn",
        ghSignedIn: false,
      }),
    );
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/t/t-flaky");
  await page.getByLabel("Message", { exact: true }).waitFor();
  const made = await page.evaluate(() => window.gramMock!.simulateOneThread());
  await pressFirstWorkspaceKey(page);
  await expect(page).toHaveURL(new RegExp(`/t/${made.orchestratorThreadId}$`));
  const menu = await openThreadMenu(page);
  await expect(menu.getByRole("menuitem", { name: "Fork thread" })).toBeVisible();
  await expect(menu.getByTestId("menu-continue-in")).toHaveCount(0);
  await expect(menu.getByTestId("menu-switch-orchestrator")).toHaveCount(0);
});

test("a saved model the session can't carry over to starts fresh on it from Settings, in place", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Codex not installed, so no Continue in… is offered: the saved Codex model needs a fresh session.
  await page.addInitScript(() => {
    sessionStorage.setItem(
      "gram.mock.launchChecks",
      JSON.stringify({
        tools: [{ tool: "claude", found: true, path: "/mock/bin/claude", version: "2.1.273" }],
        claudeSignIn: "signedIn",
        codexSignIn: "notSignedIn",
        ghSignedIn: false,
      }),
    );
    sessionStorage.setItem(
      "gram.mock.settings",
      JSON.stringify({ onboarding: { welcomeSeen: true } }),
    );
    window.gramMockHoldGates = true;
  });
  await page.goto("/settings/workspaces");
  await expect(page.getByTestId("workspace-settings")).toBeVisible();
  const made = await page.evaluate(async () => window.gramMock!.simulateOrchestration("board"));
  const saved = { agent: "codex", model: "synthetic-saved-model" } as const;
  const before = await page.evaluate(
    async ({ id, model }) => {
      const api = window.gramMock!;
      const state = (await api.listWorkspaces()).find((each) => each.workspace.id === id)!;
      const thread = await api.openOrchestrator({ workspaceId: id });
      await api.setOrchestratorCharter(id, { ...state.charter, orchestratorModel: model });
      return { thread };
    },
    { id: made.workspaceId, model: saved },
  );
  await page
    .getByRole("listitem", { name: "Workspace agent-platform" })
    .getByTestId("workspace-link")
    .click();
  const workspace = page.getByTestId("workspace-page");
  await expect(workspace.getByTestId("orchestrator-saved")).toContainText("until it starts fresh");
  await expect(workspace.getByTestId("switch-orchestrator-open")).toHaveCount(0);
  await workspace.getByTestId("start-fresh-on-open").click();
  const panel = workspace.getByTestId("start-fresh-on");
  await expect(panel.getByTestId("fresh-session-save-first")).toBeChecked();
  await panel.getByTestId("start-fresh-on-start").click();
  await expect(workspace.getByTestId("handing-off")).toBeVisible();
  await page.evaluate(() => window.gramMock!.release("handoff"));
  await expect(workspace.getByTestId("orchestrator-current")).toContainText("Codex");
  const after = await page.evaluate(
    async (id) => window.gramMock!.openOrchestrator({ workspaceId: id }),
    made.workspaceId,
  );
  // The same thread, on the saved model, in a new session.
  expect(after.id).toBe(before.thread.id);
  expect(after.model).toEqual(saved);
  expect(after.agentSessionId).not.toBe(before.thread.agentSessionId);
  await expect(workspace.getByTestId("orchestrator-saved")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Full workspace starts fresh on Grok Build and back without replacing workers", async ({
  page,
}, testInfo) => {
  await bothAgents(page, false, "claude,codex,grok,antigravity");
  await page.goto("/settings/workspaces");
  await expect(page.getByTestId("workspace-settings")).toBeVisible();
  const before = await page.evaluate(async () => {
    const api = window.gramMock!;
    const { workspaceId } = await api.simulateOrchestration("board");
    const state = (await api.listWorkspaces()).find((row) => row.workspace.id === workspaceId)!;
    const thread = await api.openOrchestrator({ workspaceId });
    await api.setOrchestratorCharter(workspaceId, { ...state.charter, autonomy: "publish" });
    return { workspaceId, thread, charter: state.charter };
  });
  await page
    .getByRole("listitem", { name: "Workspace agent-platform" })
    .getByTestId("workspace-link")
    .click();
  const workspace = page.getByTestId("workspace-page");
  const current = workspace.getByTestId("orchestrator-current");
  const grok = workspace.getByRole("button", { name: "Start fresh in Grok Build…" });
  await expect(current).toContainText("Claude Code");
  await expect(grok).toHaveCount(0);
  await page.evaluate(async ({ workspaceId, charter }) => {
    await window.gramMock!.setOrchestratorCharter(workspaceId, { ...charter, autonomy: "full" });
  }, before);
  await expect(
    workspace.getByRole("button", { name: "Start fresh in Antigravity…" }),
  ).toBeVisible();
  await grok.click();
  const sheet = page.getByTestId("continue-in-dialog");
  await expect(sheet.getByTestId("continue-in-model")).toContainText("Grok 4.6");
  await expect(sheet.getByTestId("continue-in-fresh")).toBeVisible();
  if (process.env["GRAM_E2E_SHOTS"] === "1")
    await page.screenshot({ path: testInfo.outputPath("grok-switch.png") });
  await sheet.getByTestId("continue-in-confirm").click();
  await expect(current).toContainText("Grok Build");
  const after = await page.evaluate(async (workspaceId) => {
    const api = window.gramMock!;
    const state = (await api.listWorkspaces()).find((row) => row.workspace.id === workspaceId)!;
    return { thread: await api.openOrchestrator({ workspaceId }), charter: state.charter };
  }, before.workspaceId);
  expect(after.thread.id).toBe(before.thread.id);
  expect(after.thread.agentSessionId).not.toBe(before.thread.agentSessionId);
  expect(after.charter.orchestratorModel).toMatchObject({ agent: "grok", model: "grok-4.6" });
  expect(after.charter.workerModels).toEqual(before.charter.workerModels);
  await expect(workspace.getByRole("button", { name: "Start fresh in Codex…" })).toBeVisible();
  await workspace.getByRole("button", { name: "Start fresh in Claude Code…" }).click();
  await sheet.getByTestId("continue-in-confirm").click();
  await expect(current).toContainText("Claude Code");
});
