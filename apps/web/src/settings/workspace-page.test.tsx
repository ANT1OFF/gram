// @vitest-environment happy-dom
import { DEFAULT_SETTINGS, type ProjectId, type Settings } from "@gram/contracts";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMockApi } from "@/api/mock";
import { renderInRouter } from "@/panels/test-utils";
import { useServerSettings } from "@/settings-sync/store";
import { useThreadsStore } from "@/stores/threads";
import { useUndoToasts } from "@/stores/undo-toasts";
import { useThreadDialogs } from "@/thread/thread-dialogs-store";

import { WorkspaceSettingsPage } from "./workspace-page";
import { WorkspacesSettings } from "./workspace-settings";

const settings: Settings = {
  ...DEFAULT_SETTINGS,
};

afterEach(() => {
  cleanup();
  useServerSettings.setState({ settings: undefined });
  useUndoToasts.setState({ toasts: [] });
  useThreadsStore.setState({ byId: {}, ready: false });
  useThreadDialogs.setState({ dialog: undefined });
  vi.restoreAllMocks();
});

const mount = async () => {
  // Both agents, as the mock's launch checks find both CLIs: the orchestrator can continue in Codex.
  const api = createMockApi({ speed: 0, autoplay: false, agents: ["claude", "codex"] });
  useServerSettings.setState({ settings });
  const state = await api.saveWorkspace({
    name: "platform",
    projectIds: ["p-web", "p-api"] as never,
    homeProjectId: "p-web" as ProjectId,
  });
  const stored = async () =>
    (await api.listWorkspaces()).find((each) => each.workspace.id === state.workspace.id)!;
  return { api, state, stored };
};

const undoLast = async () => {
  const toast = useUndoToasts.getState().toasts.at(-1);
  expect(toast).toBeDefined();
  await act(() => toast!.undo());
};

describe("a workspace's settings page", () => {
  it("opens Continue in Codex… on the orchestrator, the sheet the thread's menu opens", async () => {
    const { api, state } = await mount();
    const thread = await api.openOrchestrator({ workspaceId: state.workspace.id });
    useThreadsStore.getState().applyEvent({ type: "thread.upsert", thread });
    await renderInRouter(<WorkspaceSettingsPage workspaceId={state.workspace.id} />, { api });
    const open = await screen.findByTestId("switch-orchestrator-open");
    expect(open.textContent).toBe("Continue in Codex…");
    fireEvent.click(open);
    expect(useThreadDialogs.getState().dialog).toEqual({ kind: "continueIn", threadId: thread.id });
  });

  it("shows nothing new with only Claude installed", async () => {
    const { api, state } = await mount();
    vi.spyOn(api, "launchChecks").mockResolvedValue({
      checkedAt: 1,
      tools: [{ tool: "claude", found: true }],
      claudeSignIn: "signedIn",
      codexSignIn: "notSignedIn",
      ghSignedIn: false,
    } as never);
    const thread = await api.openOrchestrator({ workspaceId: state.workspace.id });
    useThreadsStore.getState().applyEvent({ type: "thread.upsert", thread });
    await renderInRouter(<WorkspaceSettingsPage workspaceId={state.workspace.id} />, { api });
    await screen.findByTestId("orchestrator-current");
    await act(async () => {});
    expect(screen.queryByTestId("switch-orchestrator-open")).toBeNull();
  });

  it("saves a change at once and offers Undo, which puts back what was there", async () => {
    const { api, state, stored } = await mount();
    await renderInRouter(<WorkspaceSettingsPage workspaceId={state.workspace.id} />, { api });
    const autonomy = await screen.findByTestId("autonomy");
    expect(autonomy.getAttribute("data-value")).toBe("full");
    fireEvent.click(within(autonomy).getByRole("radio", { name: "Supervised" }));
    await waitFor(async () => expect((await stored()).charter.autonomy).toBe("supervised"));
    await waitFor(() =>
      expect(useUndoToasts.getState().toasts.map((t) => t.title)).toEqual([
        "Autonomy set to Supervised",
      ]),
    );
    await undoLast();
    expect((await stored()).charter.autonomy).toBe("full");
  });

  it("saves when workers' pull requests merge, a choice shown only at Full", async () => {
    const { api, state, stored } = await mount();
    await renderInRouter(<WorkspaceSettingsPage workspaceId={state.workspace.id} />, { api });
    const merges = await screen.findByTestId("merge-default");
    expect(
      within(merges)
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-label")),
    ).toEqual(["When ready", "When set to", "When you say"]);
    fireEvent.click(within(merges).getByRole("radio", { name: "When you say" }));
    await waitFor(async () => expect((await stored()).charter.mergeDefault).toBe("ask"));

    fireEvent.click(
      within(screen.getByTestId("autonomy")).getByRole("radio", { name: "Supervised" }),
    );
    await waitFor(async () => expect((await stored()).charter.autonomy).toBe("supervised"));
    await waitFor(() => expect(screen.queryByTestId("merge-default")).toBeNull());
  });

  it("keeps current identity separate from optimistic model preference, refused save and Undo", async () => {
    const { api, state, stored } = await mount();
    const thread = await api.openOrchestrator({ workspaceId: state.workspace.id });
    // Explicit future preference fixture: creating/opening may seed a model of its own.
    const { orchestratorModel: _preference, ...charter } = (await stored()).charter;
    // This control explicitly uses Full, independently of future new-workspace defaults.
    await api.setOrchestratorCharter(state.workspace.id, { ...charter, autonomy: "full" });
    useThreadsStore.getState().applyEvent({ type: "thread.upsert", thread });
    await renderInRouter(<WorkspaceSettingsPage workspaceId={state.workspace.id} />, { api });
    const current = await screen.findByTestId("orchestrator-current");
    const identity = current.textContent;
    expect((await screen.findByTestId("switch-orchestrator-open")).textContent).toBe(
      "Continue in Codex…",
    );
    const select = await screen.findByTestId<HTMLSelectElement>("orchestrator-model-follow");
    expect((await stored()).charter.autonomy).toBe("full");
    expect(select.value).toBe("follow");
    const original = api.setOrchestratorCharter.bind(api);
    const pending = Promise.withResolvers<void>();
    const save = vi.spyOn(api, "setOrchestratorCharter").mockImplementationOnce(async (...args) => {
      await pending.promise;
      return original(...args);
    });
    fireEvent.change(select, { target: { value: "own" } });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(select.value).toBe("own");
    expect(screen.getByTestId<HTMLButtonElement>("switch-orchestrator-open").disabled).toBe(true);
    expect(current.textContent).toBe(identity);
    // An async callback keeps the act scope, and the act environment, open while the save that
    // was waiting on `pending` goes on; a sync one returns at once and leaves React's flush of that
    // work to run outside the act environment, which React reports.
    await act(async () => pending.resolve());
    await waitFor(() => expect(useUndoToasts.getState().toasts.at(-1)?.title).toBe("Models saved"));
    expect(screen.getByTestId<HTMLButtonElement>("switch-orchestrator-open").disabled).toBe(false);
    await undoLast();
    await waitFor(() => expect(select.value).toBe("follow"));
    expect(current.textContent).toBe(identity);
    expect((await stored()).charter.autonomy).toBe("full");
    save.mockRejectedValueOnce(new Error("Synthetic save refusal"));
    fireEvent.change(select, { target: { value: "own" } });
    expect((await screen.findByRole("alert")).textContent).toContain("Synthetic save refusal");
    await waitFor(() => expect(select.value).toBe("follow"));
    expect(current.textContent).toBe(identity);
    expect((await stored()).charter.orchestratorModel).toBeUndefined();
  });

  it("removes a repository with Undo, but keeps the home repository", async () => {
    const { api, state, stored } = await mount();
    await renderInRouter(<WorkspaceSettingsPage workspaceId={state.workspace.id} />, { api });
    const repos = within(await screen.findByTestId("workspace-repos"));
    fireEvent.click(repos.getByRole("button", { name: "Remove web" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The home repository stays. Make another one home first.",
    );
    fireEvent.click(repos.getByRole("button", { name: "Remove api" }));
    await waitFor(async () => expect((await stored()).workspace.projectIds).toEqual(["p-web"]));
    await undoLast();
    expect((await stored()).workspace.projectIds).toEqual(["p-web", "p-api"]);
  });

  it("keeps the repositories it could add behind Add repository, filtered as typed", async () => {
    const { api, state, stored } = await mount();
    const docs = (await api.listProjects()).find((project) => project.id === "p-docs")!;
    const others = Array.from({ length: 12 }, (_, i) => ({
      name: `repo-${i}`,
      root: `/synthetic/repo-${i}`,
    }));
    vi.spyOn(api, "listRepositories").mockResolvedValue({
      repos: [
        { name: "web", root: "/synthetic/web", projectId: "p-web" as ProjectId },
        { name: "api", root: "/synthetic/api", projectId: "p-api" as ProjectId },
        { name: docs.name, root: docs.root, projectId: docs.id },
        ...others,
      ],
    });
    await renderInRouter(<WorkspaceSettingsPage workspaceId={state.workspace.id} />, { api });
    expect(
      within(await screen.findByTestId("workspace-repos")).getAllByRole("listitem"),
    ).toHaveLength(2);
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);

    const toggle = screen.getByTestId("workspace-add-repo");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const filter = await screen.findByRole("searchbox", { name: "Filter repositories" });
    expect(document.activeElement).toBe(filter);
    // Only what isn't in the workspace yet.
    expect(screen.getAllByRole("checkbox")).toHaveLength(13);
    fireEvent.change(filter, { target: { value: docs.name } });
    const [box] = screen.getAllByRole("checkbox");
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    fireEvent.click(box!);
    await waitFor(async () =>
      expect((await stored()).workspace.projectIds).toEqual(["p-web", "p-api", "p-docs"]),
    );
    fireEvent.change(filter, { target: { value: "nothing-like-it" } });
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("folds each project's found scripts to one line until opened", async () => {
    const { api, state } = await mount();
    const names = ["dev", "build", "test", "lint", "typecheck", "format", "e2e", "clean", "bench"];
    const own = api.projectScripts.bind(api);
    vi.spyOn(api, "projectScripts").mockImplementation(async (projectId) => {
      const real = await own(projectId);
      const taken = new Set(real.scripts.map((script) => script.name));
      return {
        ...real,
        suggestions: names
          .filter((name) => projectId === "p-web" && !taken.has(name))
          .map((name) => ({ name, command: `pnpm run ${name}`, source: "package.json" as const })),
      };
    });
    const save = vi.spyOn(api, "saveProjectScripts");
    await renderInRouter(<WorkspaceSettingsPage workspaceId={state.workspace.id} />, { api });
    const toggle = await screen.findByRole("button", { name: "Found in this project · 9" });
    expect(screen.getAllByTestId("project-scripts-editor")).toHaveLength(2);
    expect(screen.queryAllByTestId("script-suggestion")).toHaveLength(0);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getAllByTestId("script-suggestion")).toHaveLength(9));
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter found scripts" }), {
      target: { value: "LINT" },
    });
    expect(screen.getAllByTestId("script-suggestion")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Add lint" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith("p-web", [{ name: "lint", command: "pnpm run lint" }]),
    );
    expect(await screen.findAllByTestId("project-script")).toHaveLength(1);
  });

  it("pauses with Undo, and resumes without one", async () => {
    const { api, state, stored } = await mount();
    await renderInRouter(<WorkspaceSettingsPage workspaceId={state.workspace.id} />, { api });
    fireEvent.click(await screen.findByRole("button", { name: "Pause" }));
    await waitFor(async () => expect((await stored()).paused?.reason).toBe("user"));
    expect(await screen.findByTestId("workspace-pause-reason")).toBeDefined();
    await undoLast();
    expect((await stored()).paused).toBeUndefined();
    useUndoToasts.setState({ toasts: [] });
    await act(() => api.setOrchestratorPaused(state.workspace.id, true));
    cleanup();
    await renderInRouter(<WorkspaceSettingsPage workspaceId={state.workspace.id} />, { api });
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    await waitFor(async () => expect((await stored()).paused).toBeUndefined());
    expect(useUndoToasts.getState().toasts).toEqual([]);
  });

  it("says so when the workspace is gone", async () => {
    const { api } = await mount();
    await renderInRouter(<WorkspaceSettingsPage workspaceId={"w-missing" as never} />, { api });
    expect(await screen.findByTestId("workspace-page-missing")).toBeDefined();
  });
});

describe("the workspace list", () => {
  it("shows each workspace on a line, with its settings a click away", async () => {
    const { api } = await mount();
    await renderInRouter(<WorkspacesSettings />, { api });
    const row = await screen.findByRole("listitem", { name: "Workspace platform" });
    expect(within(row).getByTestId("workspace-projects").textContent).toBe("web, api");
    expect(within(row).getByTestId("workspace-autonomy").textContent).toBe("Full");
    expect(within(row).getByTestId("workspace-working").textContent).toContain("0 working");
    expect(within(row).getByTestId("workspace-link")).toBeDefined();
    // Global options are in Defaults, the roster new workspaces start with among them: with none
    // saved, none, as the server makes them, not a built-in one they don't get.
    const defaults = screen.getByTestId("workspace-defaults");
    expect(within(defaults).getByTestId("starting-roster").textContent).toBe(
      "None: workers run on the orchestrator's model.",
    );
    // Nothing to copy from while every workspace has that same empty roster.
    expect(within(defaults).getByTestId<HTMLSelectElement>("starting-roster-from").disabled).toBe(
      true,
    );
  });
});
