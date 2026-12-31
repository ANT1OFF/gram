// @vitest-environment happy-dom
import { DEFAULT_SETTINGS } from "@gram/contracts";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMockApi } from "@/api/mock";
import { renderInRouter } from "@/panels/test-utils";
import { useServerSettings } from "@/settings-sync/store";

import { NewThreadDraft } from "./new-thread-draft";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useServerSettings.setState({ settings: undefined });
});

/** The draft over the mock, with `folder` typed as the project path. */
const setup = async (folder: string, projectsReady?: Promise<void>) => {
  useServerSettings.setState({ settings: DEFAULT_SETTINGS });
  const api = createMockApi({ speed: 0, autoplay: false });
  if (projectsReady) {
    const projects = api.listProjects();
    vi.spyOn(api, "listProjects").mockImplementation(async () => {
      await projectsReady;
      return projects;
    });
  }
  const fsFiles = vi.spyOn(api, "fsFiles");
  await renderInRouter(<NewThreadDraft />, { api });
  // The path field is under More options, folded once a folder resolves.
  fireEvent.click(screen.getByTestId("new-more-options"));
  const path = screen.getByRole("combobox", { name: "Project path" });
  // React drops a change to the value the input already holds, so `folder` of "" would leave the
  // field untyped and fall back to the most recent project once its query landed.
  fireEvent.change(path, { target: { value: " " } });
  fireEvent.change(path, { target: { value: folder } });
  const prompt = screen.getByRole<HTMLTextAreaElement>("combobox", { name: "First prompt" });
  return { fsFiles, prompt, user: userEvent.setup() };
};

// Under More options, which folds once the folder is good: there, though not in sight.
const folderChecked = () =>
  screen.findByRole("button", { name: /Resume a past session/, hidden: true });
const files = () => screen.queryByRole("listbox", { name: "Files" });
const offered = () =>
  within(screen.getByRole("listbox", { name: "Files" }))
    .getAllByRole("option")
    .map((option) => option.getAttribute("aria-label"));
const listedPaths = (fsFiles: Awaited<ReturnType<typeof setup>>["fsFiles"]) =>
  fsFiles.mock.calls.map(([target]) => ("path" in target ? target.path : undefined));

describe("New thread draft @ mentions", () => {
  it("waits for saved preferences before initializing a cold draft", async () => {
    const api = createMockApi({ speed: 0, autoplay: false });
    await renderInRouter(<NewThreadDraft />, { api });
    expect(screen.getByRole("status").textContent).toContain("Loading agent preferences");
    expect(screen.queryByRole("form", { name: "New thread" })).toBeNull();
    act(() => {
      useServerSettings.setState({
        settings: {
          ...DEFAULT_SETTINGS,
          agents: {
            ...DEFAULT_SETTINGS.agents,
            defaultModel: { agent: "codex", model: "gpt-5.5", variant: "high", speed: "fast" },
            defaultMode: "bypassPermissions",
          },
        },
      });
    });
    expect(await screen.findByRole("form", { name: "New thread" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Agent" }).textContent).toContain("Codex");
    // The choices chip says the saved mode and speed, as in a thread's composer: Bypass's lock in
    // its caution tint and Fast's bolt after the model's name, their words in its name.
    const chip = screen.getByTestId("composer-choices");
    const name = chip.getAttribute("aria-label") ?? "";
    expect(name).toContain("Mode: Allow all");
    expect(name).toContain("Speed: Fast");
    expect(chip.getAttribute("data-warning")).toBe("true");
    expect(chip.textContent).toBe("gpt-5.5");
    expect(
      [...chip.querySelectorAll<HTMLElement>("[data-chip-glyph]")].map(
        (el) => el.dataset["chipGlyph"],
      ),
    ).toEqual(["mode", "speed"]);
    expect(chip.querySelector('[data-chip-glyph="mode"] svg')?.getAttribute("class")).toContain(
      "text-warning",
    );
  });

  it("offers the project folder's files and inserts the chosen one", async () => {
    const { fsFiles, prompt, user } = await setup("/Users/dev/code/web");
    await folderChecked();
    await user.click(prompt);
    await user.type(prompt, "start with @sr");
    await waitFor(() => expect(offered()[0]).toBe("src/"));
    expect(listedPaths(fsFiles).at(-1)).toMatch(/^\/Users\/dev\/code\/web\/?$/);

    await user.keyboard("{Tab}");
    await user.type(prompt, "ret");
    await waitFor(() => expect(offered()[0]).toBe("src/retry.ts"));
    await user.keyboard("{Enter}");
    expect(prompt.value).toBe("start with @src/retry.ts ");
    expect(files()).toBeNull();
  });

  it("lists a chosen existing worktree rather than the project folder", async () => {
    const { fsFiles, prompt, user } = await setup("/Users/dev/code/api");
    await folderChecked();
    await user.click(screen.getByRole("radio", { name: "Existing worktree" }));
    const worktrees = await screen.findByRole("radiogroup", { name: "Existing worktrees" });
    const pick = within(worktrees)
      .getAllByRole("radio")
      .find((radio) => !(radio as HTMLButtonElement).disabled)!;
    await user.click(pick);

    await user.click(prompt);
    await user.type(prompt, "@");
    await waitFor(() => expect(files()).not.toBeNull());
    expect(listedPaths(fsFiles).at(-1)).toMatch(/^\/Users\/dev\/code\/api\/\.worktrees\/[^/]+$/);
  });

  it("offers nothing while no folder is chosen", async () => {
    const projects = Promise.withResolvers<void>();
    const { fsFiles, prompt, user } = await setup("", projects.promise);
    await user.click(prompt);
    await user.type(prompt, "@src");
    // Let recent projects arrive after the field was cleared, then run past the folder debounce.
    // An untyped path used to fall back to a recent project and open the list here.
    vi.useFakeTimers();
    await act(async () => {
      projects.resolve();
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(() => vi.advanceTimersByTimeAsync(900));
    expect(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Project path", hidden: true }).value,
    ).toBe("");
    expect(files()).toBeNull();
    expect(fsFiles).not.toHaveBeenCalled();
    expect(prompt.value).toBe("@src");
  });

  it("keeps More options open while typing a path after opening with no folder", async () => {
    useServerSettings.setState({ settings: DEFAULT_SETTINGS });
    const api = createMockApi({ speed: 0, autoplay: false });
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    await renderInRouter(<NewThreadDraft />, { api });

    const toggle = screen.getByTestId("new-more-options");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const path = screen.getByRole("combobox", { name: "Project path" });
    fireEvent.change(path, { target: { value: "/Users/dev/code/web" } });

    const status = await screen.findByTestId("folder-status");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(status.closest("[hidden]")).toBeNull();
    expect(path.closest("[hidden]")).toBeNull();
  });
});
