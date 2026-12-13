import type { Page } from "@playwright/test";

import { openOrchestrator } from "../e2e/thread-row";
import { motionDone } from "../e2e/settled";
import type { Shot } from "./shots";

// A worker's model picker, on Antigravity and on Claude Code: Antigravity's models as `agy` lists
// them (Gemini, its orchestration presets and the Claude it serves), and the other agents the
// worker can move to. Everything is synthetic: the agents, their sign-ins and their lists are set
// here, so the base, whose mock lists other Antigravity models, shows the same list.

const ANTIGRAVITY_MODELS = [
  ["gemini-4-neon", "Gemini 4 Neon", ["low", "medium", "high", "xhigh"]],
  ["gemini-4-carbon", "Gemini 4 Carbon", ["low", "medium", "high", "xhigh"]],
  ["gemini-4-hydrogen", "Gemini 4 Hydrogen", ["low", "medium", "high", "xhigh"]],
  ["gemini-pro-orchestrator-neon", "Orchestrator (Neon)", []],
  ["gemini-pro-orchestrator", "Orchestrator (Carbon)", []],
  ["gemini-pro-orchestrator-argon", "Orchestrator (Argon)", []],
  ["claude-opus-5-5", "Claude Opus 5.5", ["low", "medium", "high"]],
  ["claude-sonnet-5-5", "Claude Sonnet 5.5", ["low", "medium", "high"]],
].map(([id, displayName, efforts], index) => ({
  id,
  displayName,
  supportsEffort: efforts!.length > 0,
  ...(efforts!.length > 0 ? { efforts } : {}),
  ...(index === 0 ? { isDefault: true } : {}),
}));

const popup = (page: Page) => page.getByTestId("composer-choices-popup");

/**
 * The report scenario's worker, on `agent`, its choices popover open on Model; Claude Code, Codex
 * and Antigravity installed and signed in. `scrolled`: the list scrolled to the agents it can move to.
 */
const openWorkerPicker = async (page: Page, agent: "claude" | "antigravity", scrolled: boolean) => {
  await page.addInitScript((models) => {
    sessionStorage.setItem("gram.mock.agents", "claude,codex,antigravity");
    sessionStorage.setItem(
      "gram.mock.launchChecks",
      JSON.stringify({ claudeSignIn: "signedIn", codexSignIn: "signedIn", ghSignedIn: false }),
    );
    // Antigravity lists `models` from the mock's first call on, as `agy` would, in the base too.
    let mock: { listModels: (...args: unknown[]) => Promise<unknown> } | undefined;
    Object.defineProperty(window, "gramMock", {
      configurable: true,
      get: () => mock,
      set: (value: typeof mock) => {
        mock = value;
        if (value === undefined) return;
        const list = value.listModels.bind(value);
        value.listModels = async (kind, profileId) =>
          kind === "antigravity" && profileId === undefined ? { models } : list(kind, profileId);
      },
    });
  }, ANTIGRAVITY_MODELS);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/t/t-deps");
  await page.getByLabel("Message", { exact: true }).waitFor();
  const made = await page.evaluate(async (on) => {
    const api = window.gramMock!;
    const scenario = await api.simulateOrchestration("report");
    if (on === "antigravity")
      await api.setModel(scenario.workerThreadId, {
        agent: "antigravity",
        model: "gemini-4-neon",
      });
    return scenario;
  }, agent);
  // In the app rather than by URL: a reload would drop the mock's simulated workspace.
  await openOrchestrator(page, made.orchestratorThreadId);
  // The worker's name on its feature card opens its own view with the modifier.
  await page
    .getByRole("link", { name: "Return rate-limit headers" })
    .first()
    .click({ modifiers: ["ControlOrMeta"] });
  await page.waitForURL(new RegExp(`/t/${made.workerThreadId}$`));
  await page.getByLabel("Message", { exact: true }).waitFor();
  await page.getByTestId("composer-toolbar").getByTestId("composer-choices").click();
  await page.getByTestId("composer-choices-popup").waitFor();
  await page.getByRole("option").first().waitFor();
  if (scrolled)
    await page
      .getByTestId("model-group-head")
      .last()
      .evaluate((node) => node.scrollIntoView({ block: "start" }));
  await motionDone(popup(page));
};

export const ANTIGRAVITY_PICKER_SHOTS: readonly Shot[] = [
  {
    name: "antigravity-worker-picker",
    title:
      "A worker on Antigravity, its picker on Model: Gemini first, Claude via Antigravity said so, the presets named as agent teams",
    open: (page) => openWorkerPicker(page, "antigravity", false),
    element: popup,
  },
  {
    name: "antigravity-worker-picker-moves",
    title:
      "The same picker scrolled to the end: Start fresh in Claude Code and in Codex, each with its models",
    open: (page) => openWorkerPicker(page, "antigravity", true),
    element: popup,
  },
  {
    name: "claude-worker-picker-moves",
    title:
      "A worker on Claude Code scrolled to the end: Continue in Codex, then Start fresh in Antigravity with its models in the same order and words",
    open: (page) => openWorkerPicker(page, "claude", true),
    element: popup,
  },
];
