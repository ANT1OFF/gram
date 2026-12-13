import type { Page } from "@playwright/test";

/**
 * An invented workspace's Models at `width` × 1000: an orchestrator model of its own, and a Claude
 * and a Codex worker model, so each row and the Codex notes show.
 */
export const seedModelsWorkspace = async (page: Page, width: number, agents = "claude,codex") => {
  await page.setViewportSize({ width, height: 1000 });
  await page.addInitScript((available) => {
    sessionStorage.setItem("gram.mock.agents", available);
    sessionStorage.setItem(
      "gram.mock.launchChecks",
      JSON.stringify({
        claudeSignIn: "signedIn",
        codexSignIn: "signedIn",
        ghSignedIn: false,
      }),
    );
  }, agents);
  await page.goto("/settings/workspaces");
  await page.getByTestId("workspace-settings").waitFor();
  await page.evaluate(async () => {
    const api = window.gramMock!;
    const made = await api.simulateOrchestration("board");
    const state = (await api.listWorkspaces()).find(
      (each) => each.workspace.id === made.workspaceId,
    )!;
    const codex = (await api.listModels("codex")).models[0]?.id ?? "gpt-5-codex";
    await api.setOrchestratorCharter(made.workspaceId, {
      ...state.charter,
      autonomy: "full",
      orchestratorModel: {
        agent: "claude",
        model: "opus",
        speed: "standard",
        variant: "high",
      },
      workerModels: [
        {
          agent: "claude",
          model: "opus",
          speed: "standard",
          useFor: "implementation",
          default: true,
        },
        {
          agent: "codex",
          model: codex,
          speed: "standard",
          useFor: "reviews and audits",
        },
      ],
    });
  });
};
