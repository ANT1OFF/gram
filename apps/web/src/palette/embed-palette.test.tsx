// @vitest-environment happy-dom
import { DEFAULT_SETTINGS } from "@gram/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createMockApi } from "@/api/mock";
import { EMPTY_SHELL, useEmbedShell } from "@/embed/store";
import { renderInRouter } from "@/panels/test-utils";
import { useServerSettings } from "@/settings-sync/store";
import { useLayoutStore } from "@/stores/layout";
import { CommandPalette, paletteBody } from "./command-palette";

// An embedding app's pages and commands (`ShellContributions.palette`) in Gram's palette.

beforeAll(() => paletteBody.preload());
const ran = vi.fn();
beforeEach(() => {
  useServerSettings.setState({ settings: { ...DEFAULT_SETTINGS, helpers: { enabled: false } } });
  useEmbedShell.setState({
    palette: {
      placesLabel: "Agents",
      places: [{ id: "agent-1", label: "Release notes", hint: "Agent", to: "/usage" }],
      actions: [{ id: "run-1", label: "Run Release notes", keywords: ["start"], run: ran }],
    },
  });
});
afterEach(() => {
  cleanup();
  useLayoutStore.getState().closePalette();
  useEmbedShell.setState(EMPTY_SHELL);
  ran.mockReset();
});

const open = async (query: string) => {
  useLayoutStore.getState().openPalette(query);
  const api = createMockApi({ speed: 0, autoplay: false, persist: false });
  return renderInRouter(<CommandPalette />, { api });
};

it("finds the app's page by name under its heading, and goes to it", async () => {
  const { router } = await open("release");
  const places = await screen.findByRole("group", { name: "Agents" });
  fireEvent.click(within(places).getByText("Release notes"));
  await waitFor(() => expect(router.state.location.pathname).toBe("/usage"));
});

it("lists the app's commands first behind >, and runs one", async () => {
  await open(">");
  const commands = await screen.findByRole("group", { name: "Commands" });
  const first = within(commands).getAllByRole("option")[0];
  expect(first?.textContent).toContain("Run Release notes");
  fireEvent.click(first!);
  expect(ran).toHaveBeenCalledOnce();
});

it("leaves the app's pages out while nothing is typed", async () => {
  await open("");
  await screen.findByRole("group", { name: "Go to" });
  expect(screen.queryByRole("group", { name: "Agents" })).toBeNull();
});
