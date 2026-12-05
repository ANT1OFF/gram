// @vitest-environment happy-dom
import {
  DEFAULT_SETTINGS,
  keepRunningAfterQuitOn,
  RECOMMENDED,
  type LaunchChecks,
  type Settings,
} from "@gram/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMockApi } from "@/api/mock";
import { prefillDraftProject } from "@/composer/draft-prefill";
import { renderInRouter } from "@/panels/test-utils";
import { useServerSettings } from "@/settings-sync/store";

import { canStart, runsWith, toolRows } from "./tools";
import { Welcome } from "./welcome";
import { useWelcome } from "./welcome-state";

const withOnboarding = (onboarding: Partial<Settings["onboarding"]>): Settings => ({
  ...DEFAULT_SETTINGS,
  onboarding: { ...DEFAULT_SETTINGS.onboarding, ...onboarding },
});

/** Every CLI installed and signed in: set here, never read from the machine running the test. */
const ALL_READY: LaunchChecks = {
  checkedAt: 0,
  tools: [
    { tool: "claude", found: true, version: "2.1.273" },
    { tool: "codex", found: true, version: "0.160.0" },
    { tool: "git", found: true, version: "2.47.1" },
    { tool: "gh", found: true, version: "2.63.0" },
  ],
  claudeSignIn: "signedIn",
  codexSignIn: "signedIn",
  ghSignedIn: true,
};

/** A fresh session and API without re-evaluating the component, contracts and mock module graphs. */
function load(settings: Settings, checks: LaunchChecks = ALL_READY) {
  useWelcome.setState({ open: undefined });
  useServerSettings.setState({ settings });
  const api = createMockApi({ speed: 0, autoplay: false });
  vi.spyOn(api, "launchChecks").mockResolvedValue(checks);
  const updateSettings = vi.spyOn(api, "updateSettings");
  const render = () => renderInRouter(<Welcome />, { api });
  return { api, render, updateSettings };
}

afterEach(() => {
  cleanup();
  prefillDraftProject(undefined);
  useWelcome.setState({ open: undefined });
  useServerSettings.setState({ settings: undefined });
});

describe("first run", () => {
  it("leads with a repository and the agent it runs on, Skip beside Open, the rest folded", async () => {
    const { api, render, updateSettings } = load(withOnboarding({}));
    for (const profile of await api.listProfiles()) await api.removeProfile(profile.id);
    await render();

    const welcome = within(await screen.findByTestId("welcome"));
    // It leads with the repository: the screen's heading is the action.
    const heading = welcome.getByRole("heading", { name: "Open a repository" });
    expect(heading).toBeTruthy();
    await waitFor(() => expect(api.launchChecks).toHaveBeenCalled());
    await vi.mocked(api.launchChecks).mock.results[0]!.value;
    expect(await welcome.findByRole("radio", { name: /^api/ })).toBeTruthy();
    // No steps grid before the pick.
    expect(welcome.queryByRole("list", { name: "Steps to start" })).toBeNull();
    const open = welcome.getByTestId("welcome-open");
    expect(welcome.getByTestId("welcome-skip")).toBeTruthy();
    // Every agent ready: there is nothing to set up or re-check.
    expect(welcome.queryByRole("list", { name: "Tools to set up" })).toBeNull();
    expect(welcome.queryByRole("button", { name: "Check again" })).toBeNull();
    expect(welcome.queryByRole("link", { name: /^Install/ })).toBeNull();
    // The most recent repository is picked, so the one primary action opens it; picking another
    // moves the check and the button with it.
    expect(welcome.getByRole("radio", { name: /^api/ }).getAttribute("aria-checked")).toBe("true");
    expect(open.textContent).toContain("Open api");
    // What Open leads to names the picked repository.
    expect(welcome.getByTestId("welcome-next").textContent).toContain("api");
    fireEvent.click(welcome.getByRole("radio", { name: /^web/ }));
    expect(welcome.getByRole("radio", { name: /^web/ }).getAttribute("aria-checked")).toBe("true");
    expect(welcome.getByRole("radio", { name: /^api/ }).getAttribute("aria-checked")).toBe("false");
    expect(welcome.getByTestId("welcome-open").textContent).toContain("Open web");
    // How it works and the import are one footer of folds, each opening on its own.
    expect(welcome.queryByRole("list", { name: "How Gram works" })).toBeNull();
    fireEvent.click(welcome.getByRole("button", { name: "How it works" }));
    expect(welcome.getByRole("list", { name: "How Gram works" })).toBeTruthy();
    expect(welcome.queryByTestId("welcome-import-sessions")).toBeNull();
    fireEvent.click(welcome.getByRole("button", { name: "Import past CLI sessions" }));
    expect(welcome.getByTestId("welcome-import-sessions")).toBeTruthy();
    // The other ways in are behind one quiet action under the list, not a row of their own.
    expect(welcome.queryByRole("button", { name: "Open a folder…" })).toBeNull();
    expect(welcome.queryByRole("button", { name: "Clone from GitHub" })).toBeNull();
    fireEvent.click(welcome.getByRole("button", { name: "Add repository" }));
    expect(await screen.findByRole("menuitem", { name: "Open a folder…" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Clone from GitHub" })).toBeTruthy();
    // Six repositories fit; no search is offered for them.
    expect(welcome.queryByRole("searchbox", { name: "Find a repository" })).toBeNull();
    // Looking at it records nothing, and a first run never asks for a gateway key.
    expect(updateSettings).not.toHaveBeenCalled();
    expect(welcome.queryByRole("form", { name: "Connect the AI gateway" })).toBeNull();
    expect(await api.listProfiles()).toEqual([]);
  });

  it("opens the new-workspace sheet on the picked repository, and stays until a workspace is made", async () => {
    const { render, updateSettings } = load(withOnboarding({}));
    const { router } = await render();
    const welcome = within(await screen.findByTestId("welcome"));
    // A pick alone opens nothing; Open does.
    fireEvent.click(await welcome.findByRole("radio", { name: /^api/ }));
    expect(router.state.location.pathname).toBe("/");
    fireEvent.click(welcome.getByTestId("welcome-open"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/new-workspace"));
    expect(router.state.location.search).toEqual({ repo: "p-api", read: true });
    // Leaving the sheet with Esc comes back here; the sheet records it done. Going on keeps the
    // Recommended setup, on, so the new workspace starts on it, and the answer about quitting, No
    // unless changed; nothing else is recorded.
    expect(screen.getByTestId("welcome")).toBeTruthy();
    expect(updateSettings.mock.calls).toEqual([
      [
        {
          agents: {
            recommendedSetup: { enabled: true, seen: RECOMMENDED.version },
            keepRunningAfterQuit: false,
          },
        },
      ],
    ]);
  });

  it("keeps the Recommended setup off when switched off here, and saves it only on going on", async () => {
    const { render, updateSettings } = load(withOnboarding({}));
    await render();
    const welcome = within(await screen.findByTestId("welcome"));
    const toggle = welcome.getByTestId("welcome-recommended-switch");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    // One click turns it off, once: nothing around the switch clicks it again.
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.getAttribute("aria-labelledby")).toBeTruthy();
    expect(updateSettings).not.toHaveBeenCalled();
    fireEvent.click(welcome.getByRole("button", { name: "Skip" }));
    await waitFor(() =>
      expect(updateSettings.mock.calls).toEqual([
        [
          {
            agents: {
              recommendedSetup: { enabled: false, seen: RECOMMENDED.version },
              keepRunningAfterQuit: false,
            },
          },
        ],
        [{ onboarding: { welcomeSeen: true } }],
      ]),
    );
  });

  it("asks once whether agents keep running after quit, No unless changed, and No installs nothing", async () => {
    const { api, render, updateSettings } = load(withOnboarding({}));
    await render();
    const welcome = within(await screen.findByTestId("welcome"));
    const ask = within(await welcome.findByTestId("welcome-keep-running"));
    // It says plainly what Yes does: a service of yours, agents and their spend carrying on.
    expect(
      ask.getByRole("radio", { name: /Keep them running/ }).getAttribute("aria-description"),
    ).toMatch(
      /Installs a service of yours that runs agents after you quit, using your subscription/,
    );
    expect(ask.getByRole("radio", { name: /Stop them/ }).getAttribute("aria-checked")).toBe("true");
    // Looking at it records nothing; leaving the welcome records the answer, No.
    expect(updateSettings).not.toHaveBeenCalled();
    fireEvent.click(welcome.getByRole("button", { name: "Skip" }));
    await waitFor(() =>
      expect(updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          agents: expect.objectContaining({ keepRunningAfterQuit: false }),
        }),
      ),
    );
    // No: nothing is kept running, now or at the next start.
    const settings = await api.getSettings();
    expect(settings.agents.keepRunningAfterQuit).toBe(false);
    expect(keepRunningAfterQuitOn(settings)).toBe(false);
    expect(await api.keptHost()).toMatchObject({ on: false, running: false });

    // Answered, it is never asked again, even if the first run shows once more.
    cleanup();
    const again = load(withOnboarding({}));
    useServerSettings.setState({
      settings: { ...settings, onboarding: { ...settings.onboarding, welcomeSeen: false } },
    });
    await again.render();
    await screen.findByTestId("welcome-recommended");
    expect(screen.queryByTestId("welcome-keep-running")).toBeNull();
  });

  it("waits to know whether this machine can keep agents running, so a quick Skip can't pass the ask by", async () => {
    const { api, render } = load(withOnboarding({}));
    let answer!: (status: Awaited<ReturnType<typeof api.keptHost>>) => void;
    vi.spyOn(api, "keptHost").mockReturnValue(new Promise((done) => (answer = done)));
    await render();
    await waitFor(() => expect(api.keptHost).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
    answer({ available: true, on: false, running: false, sessions: 0 });
    expect(await screen.findByTestId("welcome-keep-running")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Skip" })).toBeTruthy();
  });

  it("records Keep them running when picked, and isn't asked where this machine can't keep them", async () => {
    const { render, updateSettings } = load(withOnboarding({}));
    await render();
    const ask = within(await screen.findByTestId("welcome-keep-running"));
    fireEvent.click(ask.getByRole("radio", { name: /Keep them running/ }));
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await waitFor(() =>
      expect(updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          agents: expect.objectContaining({ keepRunningAfterQuit: true }),
        }),
      ),
    );

    cleanup();
    const elsewhere = load(withOnboarding({}));
    vi.spyOn(elsewhere.api, "keptHost").mockResolvedValue({
      available: false,
      on: false,
      running: false,
      sessions: 0,
    });
    await elsewhere.render();
    await screen.findByTestId("welcome-recommended");
    await waitFor(() => expect(elsewhere.api.keptHost).toHaveBeenCalled());
    expect(screen.queryByTestId("welcome-keep-running")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await waitFor(() =>
      expect(elsewhere.updateSettings).toHaveBeenCalledWith({ onboarding: { welcomeSeen: true } }),
    );
    for (const [patch] of elsewhere.updateSettings.mock.calls)
      expect(patch.agents ?? {}).not.toHaveProperty("keepRunningAfterQuit");
  });

  it("adds a repository found in the default folder before opening the sheet on it", async () => {
    const { api, render } = load(withOnboarding({}));
    const add = vi.spyOn(api, "addProject");
    const { router } = await render();
    const welcome = within(await screen.findByTestId("welcome"));
    // A double-click opens the row it is on.
    const infra = await welcome.findByRole("radio", { name: /^infra/ });
    fireEvent.doubleClick(infra);
    await waitFor(() => expect(add).toHaveBeenCalledWith("/Users/dev/Documents/code/infra"));
    const project = await add.mock.results[0]!.value;
    await waitFor(() => expect(router.state.location.pathname).toBe("/new-workspace"));
    expect(router.state.location.search).toEqual({ repo: project.id, read: true });
  });

  it("makes Open a folder… the primary action when there is no repository to pick", async () => {
    const { api, render } = load(withOnboarding({}));
    vi.spyOn(api, "listRepositories").mockResolvedValue({ repos: [] });
    await render();
    const welcome = within(await screen.findByTestId("welcome"));
    const folder = await welcome.findByRole("button", { name: "Open a folder…" });
    await waitFor(() => expect(api.listRepositories).toHaveBeenCalled());
    expect(welcome.queryByRole("radiogroup", { name: "Repositories" })).toBeNull();
    expect(welcome.queryByTestId("welcome-open")).toBeNull();
    expect(folder).toBeTruthy();
    expect(welcome.getByRole("button", { name: "Clone from GitHub" })).toBeTruthy();
  });

  it("offers a focused search once the repositories outgrow the list", async () => {
    const { api, render } = load(withOnboarding({}));
    const repos = Array.from({ length: 9 }, (_, i) => ({
      name: `repo-${i}`,
      root: `/Users/dev/code/repo-${i}`,
    }));
    vi.spyOn(api, "listRepositories").mockResolvedValue({
      repos: [...repos, { name: "billing", root: "/Users/dev/work/billing" }],
    });
    await render();
    const welcome = within(await screen.findByTestId("welcome"));
    const search = await welcome.findByRole("searchbox", { name: "Find a repository" });
    expect(document.activeElement).toBe(search);
    expect(welcome.getAllByTestId("welcome-repo")).toHaveLength(6);
    expect(welcome.getByTestId("welcome-repos-more").textContent).toContain("4 more");
    fireEvent.change(search, { target: { value: "bill" } });
    expect(welcome.getAllByTestId("welcome-repo").map((row) => row.textContent)).toEqual([
      expect.stringContaining("billing"),
    ]);
    // The best match is picked, so Open and Return open it.
    expect(welcome.getByTestId("welcome-open").textContent).toContain("Open billing");
    fireEvent.change(search, { target: { value: "nope" } });
    expect(welcome.getByTestId("welcome-repos-none").textContent).toContain("nope");
    expect(welcome.queryByTestId("welcome-open")).toBeNull();
    // Escape clears the search before anything else hears it.
    fireEvent.keyDown(search, { key: "Escape" });
    expect((search as HTMLInputElement).value).toBe("");
  });

  it("is skipped for good", async () => {
    const { render, updateSettings } = load(withOnboarding({}));
    await render();
    const welcome = within(await screen.findByTestId("welcome"));
    fireEvent.click(welcome.getByRole("button", { name: "Skip" }));
    expect(screen.queryByTestId("welcome")).toBeNull();
    await waitFor(() =>
      expect(updateSettings).toHaveBeenCalledWith({ onboarding: { welcomeSeen: true } }),
    );
  });

  it("offers a re-check, read-only, while a tool needs something", async () => {
    const { api, render, updateSettings } = load(withOnboarding({}), {
      ...ALL_READY,
      claudeSignIn: "notSignedIn",
    });
    await render();
    const welcome = within(await screen.findByTestId("welcome"));
    const rows = within(await welcome.findByRole("list", { name: "Tools to set up" })).getAllByRole(
      "listitem",
    );
    // The ready agent is named in the line under Open; only the one to sign in to is listed.
    expect(welcome.getByTestId("welcome-runs-with").getAttribute("data-ready")).toBe("true");
    expect(rows.map((item) => item.getAttribute("data-tool"))).toEqual(["claude"]);
    expect(rows[0]?.getAttribute("data-state")).toBe("attention");
    fireEvent.click(welcome.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(api.launchChecks).toHaveBeenCalledWith(true));
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("keeps an agent another one covers to one quiet row with its install docs", async () => {
    const { api, render } = load(withOnboarding({}), {
      ...ALL_READY,
      tools: ALL_READY.tools.filter((tool) => tool.tool !== "claude"),
      claudeSignIn: "unknown",
    });
    await render();
    const welcome = within(await screen.findByTestId("welcome"));
    const rows = within(await welcome.findByRole("list", { name: "Tools to set up" })).getAllByRole(
      "listitem",
    );
    const [claude] = rows;
    expect(rows).toHaveLength(1);
    expect(claude?.getAttribute("data-state")).toBe("optional");
    // Optional: the remedy is on its hover, not spelled out under it.
    expect(within(claude!).queryByTestId("welcome-remedy")).toBeNull();
    const install = within(claude!).getByRole("link", { name: /^Install Claude Code/ });
    expect(install.getAttribute("href")).toBe("https://docs.claude.com/en/docs/claude-code/setup");
    expect(welcome.getByTestId("welcome-runs-with").getAttribute("data-ready")).toBe("true");
    fireEvent.click(welcome.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(api.launchChecks).toHaveBeenCalledWith(true));
  });

  it("with no agent ready, offers to install each and calls opening a repository setup", async () => {
    const { render } = load(withOnboarding({}), {
      ...ALL_READY,
      tools: ALL_READY.tools.filter((tool) => tool.tool !== "claude" && tool.tool !== "codex"),
      claudeSignIn: "unknown",
      codexSignIn: "notSignedIn",
    });
    await render();
    const welcome = within(await screen.findByTestId("welcome"));
    const rows = within(await welcome.findByRole("list", { name: "Tools to set up" })).getAllByRole(
      "listitem",
    );
    expect(welcome.getByTestId("welcome-runs-with").getAttribute("data-ready")).toBe("false");
    expect(rows.map((row) => row.getAttribute("data-tool"))).toEqual(["claude", "codex"]);
    for (const row of rows) {
      expect(row.getAttribute("data-state")).toBe("missing");
      expect(within(row).getByTestId("welcome-remedy").textContent).toContain("npm i -g");
      expect(within(row).getByRole("link", { name: /^Install/ })).toBeTruthy();
    }
    // The repository action only sets it up.
    expect(welcome.getByTestId("welcome-open").getAttribute("data-setup")).toBe("true");
  });

  it("shows nothing after the first run", async () => {
    const { render, updateSettings } = load(withOnboarding({ welcomeSeen: true }));
    await render();
    await waitFor(() => expect(useWelcome.getState().open).toBe(false));
    expect(screen.queryByTestId("welcome")).toBeNull();
    expect(updateSettings).not.toHaveBeenCalled();
  });
});

describe("toolRows", () => {
  const checks: LaunchChecks = {
    checkedAt: 0,
    tools: [
      { tool: "claude", found: true, version: "2.1.273" },
      { tool: "git", found: false },
      { tool: "gh", found: true, version: "2.63.0" },
      { tool: "codex", found: false, upgradeCommand: "npm i -g @openai/codex@0.154.0" },
    ],
    claudeSignIn: "notSignedIn",
    ghSignedIn: false,
  };

  it("lists the agents first, and with neither ready both say what to do", () => {
    const rows = toolRows(checks);
    expect(rows.map((row) => [row.tool, row.state])).toEqual([
      ["claude", "attention"],
      ["codex", "missing"],
      ["git", "missing"],
      ["gh", "attention"],
    ]);
    // The remedy carries the command to run: the server's pinned upgrade, and each sign-in.
    expect(rows[1]?.detail).toContain("`npm i -g @openai/codex@0.154.0`");
    expect(rows[1]?.detail).toContain("`codex login`");
    expect(rows[3]?.detail).toContain("`gh auth login`");
    expect(canStart(rows)).toBe(false);
  });

  it("tells someone with neither agent how to install each one", () => {
    const neither: LaunchChecks = {
      ...checks,
      claudeSignIn: "unknown",
      tools: [{ tool: "git", found: true, version: "2.47.1" }],
    };
    const rows = toolRows(neither);
    expect(rows.map((row) => [row.tool, row.state])).toEqual([
      ["claude", "missing"],
      ["codex", "missing"],
      ["git", "ready"],
      ["gh", "optional"],
    ]);
    expect(rows[0]?.detail).toContain("`npm i -g @anthropic-ai/claude-code`");
    expect(rows[1]?.detail).toContain("`npm i -g @openai/codex`");
    expect(canStart(rows)).toBe(false);
  });

  it("supports a Codex-only install, with Claude Code and GitHub optional", () => {
    const onlyCodex: LaunchChecks = {
      ...checks,
      codexSignIn: "signedIn",
      tools: [
        { tool: "git", found: true, version: "2.47.1" },
        { tool: "codex", found: true, version: "0.160.0" },
      ],
    };
    const rows = toolRows(onlyCodex);
    expect(rows.map((row) => [row.tool, row.state])).toEqual([
      ["claude", "optional"],
      ["codex", "ready"],
      ["git", "ready"],
      ["gh", "optional"],
    ]);
    expect(canStart(rows)).toBe(true);
  });

  it("supports a Claude-only install, with Codex optional", () => {
    const onlyClaude: LaunchChecks = {
      ...checks,
      claudeSignIn: "signedIn",
      ghSignedIn: true,
      tools: [
        { tool: "claude", found: true, version: "2.1.273" },
        { tool: "git", found: true, version: "2.47.1" },
      ],
    };
    const rows = toolRows(onlyClaude);
    expect(rows.map((row) => [row.tool, row.state])).toEqual([
      ["claude", "ready"],
      ["codex", "optional"],
      ["git", "ready"],
      ["gh", "optional"],
    ]);
    expect(canStart(rows)).toBe(true);
  });

  it("starts with Antigravity alone, whose sign-in it can't read, so it says how to sign in", () => {
    const onlyAgy: LaunchChecks = {
      ...checks,
      claudeSignIn: "unknown",
      tools: [
        { tool: "git", found: true, version: "2.47.1" },
        { tool: "antigravity", found: true, version: "1.5.23" },
        { tool: "grok", found: false },
      ],
    };
    const rows = toolRows(onlyAgy);
    expect(rows.map((row) => [row.tool, row.state])).toEqual([
      ["claude", "optional"],
      ["codex", "optional"],
      ["antigravity", "ready"],
      ["git", "ready"],
      ["gh", "optional"],
    ]);
    expect(rows[2]?.detail).toContain("`agy`");
    expect(canStart(rows)).toBe(true);
    expect(runsWith(rows)).toMatchObject({ ready: true, agents: ["antigravity"] });
  });
});

const words = (checks: LaunchChecks) => runsWith(toolRows(checks));

describe("runsWith", () => {
  const base: LaunchChecks = {
    checkedAt: 0,
    tools: [{ tool: "git", found: true, version: "2.47.1" }],
    claudeSignIn: "unknown",
    ghSignedIn: true,
  };

  it("names the ready agent, or both when both are", () => {
    const codex = {
      ...base,
      codexSignIn: "signedIn" as const,
      tools: [...base.tools, { tool: "codex" as const, found: true, version: "0.160.0" }],
    };
    expect(words(codex)).toMatchObject({ ready: true, agents: ["codex"] });
    const both = {
      ...codex,
      claudeSignIn: "signedIn" as const,
      tools: [...codex.tools, { tool: "claude" as const, found: true, version: "2.1.273" }],
    };
    expect(words(both)).toMatchObject({ ready: true, agents: ["claude", "codex"] });
    // Without git neither can start; the line says what is missing.
    const noGit = words({ ...both, tools: both.tools.filter((tool) => tool.tool !== "git") });
    expect(noGit).toMatchObject({ ready: false, agents: ["claude", "codex"] });
    expect(noGit.words).toContain("git");
  });

  it("says what to do first while no agent is ready", () => {
    expect(words(base)).toMatchObject({ ready: false, agents: [] });
    const signIn = {
      ...base,
      claudeSignIn: "notSignedIn" as const,
      tools: [...base.tools, { tool: "claude" as const, found: true, version: "2.1.273" }],
    };
    // Installed but signed out, it asks for the sign-in rather than an install.
    expect(words(signIn)).toMatchObject({ ready: false, agents: [] });
    expect(words(signIn).words).not.toBe(words(base).words);
  });
});
