// @vitest-environment happy-dom
import { DEFAULT_SETTINGS, type ProjectId, type Settings } from "@gram/contracts";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { createMockApi } from "@/api/mock";
import { OrchestratorChips } from "@/orchestration/worker-banner";
import { renderWithRouter } from "@/panels/test-utils";
import { useServerSettings } from "@/settings-sync/store";
import { useThreadsStore } from "@/stores/threads";
import { useUndoToasts } from "@/stores/undo-toasts";

import { WORKSPACE_SECTIONS } from "./workspace-sections";
import { autonomyLevel } from "./workspace-settings-model";
import { useWorkspaceSheet, WORKSPACE_SHEET_TEST_ID, WorkspaceSheet } from "./workspace-sheet";

const settings: Settings = {
  ...DEFAULT_SETTINGS,
};

afterEach(() => {
  cleanup();
  useServerSettings.setState({ settings: undefined });
  useUndoToasts.setState({ toasts: [] });
  useThreadsStore.setState({ byId: {}, ready: false });
  useWorkspaceSheet.setState({ open: false, workspaceId: undefined });
});

/** A workspace with its orchestrator open, its header beside the dialog as the app mounts it. */
const mount = async () => {
  const api = createMockApi({ speed: 0, autoplay: false });
  useServerSettings.setState({ settings });
  const state = await api.saveWorkspace({
    name: "platform",
    projectIds: ["p-web", "p-api"] as never,
    homeProjectId: "p-web" as ProjectId,
  });
  const thread = await api.openOrchestrator({ workspaceId: state.workspace.id });
  useThreadsStore.getState().applyEvent({ type: "thread.upsert", thread });
  const view = renderWithRouter(
    <>
      <OrchestratorChips thread={thread} />
      <WorkspaceSheet />
    </>,
    api,
  );
  const stored = async () =>
    (await api.listWorkspaces()).find((each) => each.workspace.id === state.workspace.id)!;
  return { ...view, api, state, stored };
};

const sheet = () => screen.queryByTestId(WORKSPACE_SHEET_TEST_ID);

const openSection = async (dialog: HTMLElement, name: string) =>
  fireEvent.click(await within(dialog).findByRole("tab", { name }));

describe("workspace settings in a dialog", () => {
  it("opens from the orchestrator's header, named for the workspace, and saves as the page does", async () => {
    const { stored } = await mount();
    expect(sheet()).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Workspace settings" }));
    const dialog = await screen.findByRole("dialog", { name: "platform" });
    expect(dialog.getAttribute("data-testid")).toBe(WORKSPACE_SHEET_TEST_ID);
    // One section at a time, starting with what the workspace is.
    expect(await within(dialog).findByLabelText("Name")).toBeDefined();
    expect(within(dialog).queryByTestId("autonomy")).toBeNull();
    await openSection(dialog, "Permissions");
    await waitFor(() => expect(within(dialog).queryByLabelText("Name")).toBeNull());
    // Each level says what it allows on its own card; a new workspace is at Full.
    const autonomy = await within(dialog).findByTestId("autonomy");
    expect(autonomy.getAttribute("data-value")).toBe("full");
    expect(within(autonomy).getAllByText(autonomyLevel("full").description)).toHaveLength(1);
    // The Settings page's way back and its Open orchestrator have no place over the orchestrator.
    expect(within(dialog).queryByTestId("workspace-page-back")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Open orchestrator" })).toBeNull();
    fireEvent.click(within(autonomy).getByRole("radio", { name: "Ask first" }));
    await waitFor(async () => expect((await stored()).charter.autonomy).toBe("supervised"));
    await waitFor(() =>
      expect(useUndoToasts.getState().toasts.map((t) => t.title)).toEqual([
        "Pushes and merges set to Ask first",
      ]),
    );
  });

  it("has every section the Settings page has, one at a time", async () => {
    await mount();
    fireEvent.click(await screen.findByRole("button", { name: "Workspace settings" }));
    const dialog = await screen.findByRole("dialog", { name: "platform" });
    const names = (await within(dialog).findAllByRole("tab")).map((tab) => tab.textContent);
    expect(names).toEqual(WORKSPACE_SECTIONS.map((section) => section.label));
    for (const name of names) {
      await openSection(dialog, name);
      expect(await within(dialog).findByRole("heading", { level: 3, name })).toBeDefined();
      await waitFor(() =>
        expect(within(dialog).getAllByRole("heading", { level: 3 })).toHaveLength(1),
      );
    }
  });

  it("saves a name still being typed when another section is opened", async () => {
    const { stored } = await mount();
    fireEvent.click(await screen.findByRole("button", { name: "Workspace settings" }));
    const dialog = await screen.findByRole("dialog", { name: "platform" });
    const name = await within(dialog).findByLabelText("Name");
    act(() => name.focus());
    fireEvent.change(name, { target: { value: "platform-2" } });
    const tab = within(dialog).getByRole("tab", { name: "Workers" });
    act(() => tab.focus());
    fireEvent.click(tab);
    await waitFor(async () => expect((await stored()).workspace.name).toBe("platform-2"));
  });

  it("closes with its Close button and with Esc", async () => {
    await mount();
    fireEvent.click(await screen.findByRole("button", { name: "Workspace settings" }));
    fireEvent.click(await screen.findByTestId("workspace-sheet-close"));
    expect(useWorkspaceSheet.getState().open).toBe(false);
    await waitFor(() => expect(sheet()).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Workspace settings" }));
    const dialog = await screen.findByRole("dialog", { name: "platform" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(useWorkspaceSheet.getState().open).toBe(false));
  });

  it("closes when something in it goes elsewhere", async () => {
    const { router } = await mount();
    fireEvent.click(await screen.findByRole("button", { name: "Workspace settings" }));
    await screen.findByRole("dialog", { name: "platform" });
    await act(() => router.navigate({ to: "/w/some/memory" as never }));
    await waitFor(() => expect(useWorkspaceSheet.getState().open).toBe(false));
  });
});
