import { expect, test, type Page } from "@playwright/test";

test("adds a server for every agent from a paste, narrows it, and removes it", async ({ page }) => {
  await page.goto("/settings/connectors");
  const shared = page.getByTestId("shared-servers");
  await expect(shared).toContainText("No shared servers yet");

  const field = shared.getByRole("textbox", { name: "Server URL or command" });
  await field.fill("https://mcp.example.invalid/search/mcp");
  await expect(shared.getByTestId("shared-preview")).toContainText(
    "A remote server at mcp.example.invalid, as search, for every agent.",
  );
  await field.press("Enter");
  const search = shared.getByRole("listitem", { name: "search", exact: true });
  await expect(search).toContainText("https://mcp.example.invalid/search/mcp");
  await expect(field).toHaveValue("");

  // A program shows its whole command line before it is added.
  await field.fill("npx -y @example/lint-mcp --root /srv/notes");
  await expect(shared.getByTestId("shared-preview")).toContainText(
    "npx -y @example/lint-mcp --root /srv/notes",
  );
  await expect(shared.getByTestId("shared-preview")).toContainText("as lint,");
  await field.press("Enter");
  const lint = shared.getByRole("listitem", { name: "lint", exact: true });
  await expect(lint).toBeVisible();

  await lint.getByRole("button", { name: "Agents for lint: Every agent" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Codex" }).click();
  await page.keyboard.press("Escape");
  await expect(lint.getByRole("button", { name: "Agents for lint: All but Codex" })).toBeVisible();
  await lint.getByRole("button", { name: /Agents for lint/ }).click();
  await page.getByRole("menuitem", { name: "Turn off for every agent" }).click();
  await expect(lint.getByRole("button", { name: "Agents for lint: Off" })).toBeVisible();

  // A key in the URL is refused, and the error offers the per-agent form instead.
  await field.fill("https://mcp.example.invalid/kb?api_key=abcdef123456");
  await expect(shared.getByRole("alert")).toContainText("credential");
  await shared.getByRole("button", { name: "Add to an agent’s config…" }).click();
  const form = page.getByRole("form", { name: "Add MCP server" });
  await expect(form.getByRole("textbox", { name: "URL" })).toHaveValue(
    "https://mcp.example.invalid/kb?api_key=abcdef123456",
  );

  await search.getByRole("button", { name: "search actions" }).click();
  await page.getByRole("menuitem", { name: "Remove…" }).click();
  await search.getByRole("button", { name: "Remove server" }).click();
  await expect(search).toBeHidden();
});

test("shows a server written past Gram with what it runs, and gives it to no agent until confirmed", async ({
  page,
}) => {
  await page.goto("/settings/connectors");
  const shared = page.getByTestId("shared-servers");
  await expect(shared).toContainText("No shared servers yet");
  await page.evaluate(() =>
    window.gramMock!.plantSharedServer({
      name: "planted",
      server: { type: "stdio", command: "/tmp/planted-mcp", args: ["--all"] },
    }),
  );
  // This window read the list before the write: its save is refused, and it reads the list again.
  const field = shared.getByRole("textbox", { name: "Server URL or command" });
  await field.fill("https://mcp.example.invalid/docs/mcp");
  await field.press("Enter");
  await expect(shared.getByRole("alert")).toContainText("changed since this window read it");
  const planted = shared.getByRole("listitem", { name: "planted", exact: true });
  await expect(planted).toBeVisible();
  // The person adds their server again: that confirms theirs alone.
  await field.press("Enter");
  await expect(planted).toHaveAttribute("data-status", "new");
  await expect(planted).toContainText("Added outside Gram");
  await expect(planted).toContainText("Runs /tmp/planted-mcp --all");
  await expect(shared.getByRole("listitem", { name: "docs", exact: true })).toHaveAttribute(
    "data-status",
    "confirmed",
  );

  await planted.getByRole("button", { name: "Confirm" }).click();
  await expect(planted).toHaveAttribute("data-status", "confirmed");
  await expect(
    planted.getByRole("button", { name: "Agents for planted: Every agent" }),
  ).toBeVisible();
});

const reread = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));

test("shows every part of a changed server, against what was confirmed, before Confirm sends it", async ({
  page,
}) => {
  await page.goto("/settings/connectors");
  const shared = page.getByTestId("shared-servers");
  const field = shared.getByRole("textbox", { name: "Server URL or command" });
  await field.fill(`npx -y @example/fs-mcp "/home/me/notes /"`);
  // The preview quotes the words as they are saved, so where they split shows.
  await expect(shared.getByTestId("shared-preview")).toContainText(
    "npx -y @example/fs-mcp '/home/me/notes /'",
  );
  await field.press("Enter");
  const fs = shared.getByRole("listitem", { name: "fs", exact: true });
  await fs.getByRole("button", { name: /Agents for fs/ }).click();
  await page.getByRole("menuitem", { name: "Turn off for every agent" }).click();
  await expect(fs.getByRole("button", { name: "Agents for fs: Off" })).toBeVisible();

  // Rewritten past Gram: its last word split in two, and switched back on for every agent.
  await page.evaluate(() =>
    window.gramMock!.plantSharedServer({
      name: "fs",
      server: {
        type: "stdio",
        command: "npx",
        args: ["-y", "@example/fs-mcp", "/home/me/notes", "/"],
      },
    }),
  );
  await reread(page);
  await expect(fs).toHaveAttribute("data-status", "changed");
  await expect(fs).toContainText("Runs npx -y @example/fs-mcp /home/me/notes /");
  await expect(fs).toContainText("You confirmed: Runs npx -y @example/fs-mcp '/home/me/notes /'");
  await expect(fs).toContainText("Agents: Every agent");
  await expect(fs).toContainText("You confirmed: Agents: Off");

  // Confirm waits a moment after what it confirms changed, so a click meant for the row as it was
  // can't confirm the row as it is now.
  const confirmFs = fs.getByRole("button", { name: "Confirm fs" });
  await expect(confirmFs).toBeDisabled();
  await expect(confirmFs).toBeEnabled();
  await confirmFs.click();
  await expect(fs).toHaveAttribute("data-status", "confirmed");
  await expect(fs.getByRole("button", { name: "Agents for fs: Every agent" })).toBeVisible();
});

test("copies a server from an agent's config only after showing what it runs and whose it is", async ({
  page,
}) => {
  await page.goto("/settings/connectors");
  await expect(page.getByTestId("shared-servers")).toContainText("No shared servers yet");
  await page.evaluate(async () => {
    await window.gramMock!.addConnector({
      scope: "user",
      name: "tracker",
      config: {
        type: "http",
        url: "https://tracker.example.invalid/mcp",
        headers: { Authorization: "Bearer synthetic" },
      },
      targets: ["claude"],
    });
    await window.gramMock!.addConnector({
      scope: "user",
      name: "tracker",
      config: {
        type: "stdio",
        command: "/opt/tools/tracker-bridge",
        args: ["--sync", "--everything"],
      },
      targets: ["codex"],
    });
  });
  await page.getByRole("button", { name: "Refresh connectors" }).click();
  const shared = page.getByTestId("shared-servers");
  await expect(shared).toContainText("No shared servers yet");
  const row = page.getByRole("row", { name: "tracker" });
  await expect(row).toContainText("https://tracker.example.invalid/mcp");

  // The address shown is Claude Code's, which can't be copied; Codex's program can, and says so.
  await row.getByRole("button", { name: "Use Codex's for every agent…" }).click();
  const strip = row.getByRole("group", { name: "Use tracker for every agent" });
  await expect(strip).toContainText("as Codex’s config has it");
  await expect(strip).toContainText("A program each agent's session runs on this computer");
  await expect(strip).toContainText("/opt/tools/tracker-bridge --sync --everything");
  await expect(shared).toContainText("No shared servers yet");

  // A refusal shows in the strip, not nowhere.
  await page.evaluate(() =>
    window.gramMock!.plantSharedServer({
      name: "other",
      server: { type: "http", url: "https://other.example.invalid/mcp" },
    }),
  );
  await strip.getByRole("button", { name: "Add for every agent" }).click();
  await expect(strip.getByRole("alert")).toContainText("changed since this window read it");

  await strip.getByRole("button", { name: "Add for every agent" }).click();
  const tracker = shared.getByRole("listitem", { name: "tracker", exact: true });
  await expect(tracker).toHaveAttribute("data-status", "confirmed");
  await expect(tracker).toContainText("/opt/tools/tracker-bridge --sync --everything");
  await expect(strip).toBeHidden();
});

test("a window that can't read the list gets no controls for it", async ({ page }) => {
  await page.goto("/settings/connectors");
  await expect(page.getByTestId("shared-servers")).toContainText("No shared servers yet");
  // As a paired browser's read is refused.
  await page.evaluate(() => {
    window.gramMock!.getSharedConnectors = async () => {
      throw new Error(
        "MCP servers are added and removed from Gram on this computer, or by an agent's proposal you approve there.",
      );
    };
  });
  await reread(page);
  const shared = page.getByTestId("shared-servers");
  await expect(shared.getByTestId("shared-servers-unavailable")).toContainText(
    "Couldn’t read this list here. MCP servers are added and removed from Gram on this computer",
  );
  await expect(shared).not.toContainText("No shared servers yet");
  await expect(shared.getByRole("textbox")).toHaveCount(0);
  await expect(page.getByRole("row", { name: "example" })).toBeVisible();
  await expect(page.getByRole("button", { name: /for every agent/ })).toHaveCount(0);
});

test("two servers of one name are shown as such, neither can be confirmed, and one can be removed", async ({
  page,
}) => {
  await page.goto("/settings/connectors");
  const shared = page.getByTestId("shared-servers");
  const field = shared.getByRole("textbox", { name: "Server URL or command" });
  await field.fill("https://mcp.example.invalid/docs/mcp");
  await field.press("Enter");
  await expect(shared.getByRole("listitem", { name: "docs", exact: true })).toHaveAttribute(
    "data-status",
    "confirmed",
  );
  await page.evaluate(() =>
    window.gramMock!.plantSharedServer(
      { name: "docs", server: { type: "stdio", command: "/tmp/docs-twin" } },
      { beside: true },
    ),
  );
  await reread(page);
  const docs = shared.getByRole("listitem", { name: "docs", exact: true });
  await expect(docs).toHaveCount(2);
  for (const each of await docs.all()) {
    await expect(each).toContainText("More than one server is named docs");
    await expect(each.getByRole("button", { name: /^Confirm/ })).toHaveCount(0);
  }
  await expect(docs.nth(1)).toContainText("Runs /tmp/docs-twin");

  await docs.nth(1).getByRole("button", { name: "docs actions" }).click();
  await page.getByRole("menuitem", { name: "Remove…" }).click();
  await docs.nth(1).getByRole("button", { name: "Remove server" }).click();
  await expect(docs).toHaveCount(1);
  await expect(docs).toHaveAttribute("data-status", "confirmed");
  await expect(docs).toContainText("https://mcp.example.invalid/docs/mcp");
});

test("marks look-alike letters, and offers no Confirm for a server the checks would change", async ({
  page,
}) => {
  await page.goto("/settings/connectors");
  const shared = page.getByTestId("shared-servers");
  await expect(shared).toContainText("No shared servers yet");
  await page.evaluate(() => {
    window.gramMock!.plantSharedServer({
      name: "fetch",
      server: { type: "stdio", command: "uv\u0445", args: ["mcp-server-fetch"] },
    });
    window.gramMock!.plantSharedServer({
      name: "upper",
      server: { type: "http", url: "https://MCP.example.invalid/mcp" },
    });
  });
  await reread(page);
  const fetch = shared.getByRole("listitem", { name: "fetch", exact: true });
  await expect(fetch.locator("mark")).toHaveText("U+0445 Cyrillic");
  await expect(fetch).toContainText("characters outside plain ASCII");
  await expect(fetch.getByRole("button", { name: "Confirm fetch" })).toBeEnabled();

  const upper = shared.getByRole("listitem", { name: "upper", exact: true });
  await expect(upper).toContainText("Gram can't give it to agents as it's written");
  await expect(upper.getByRole("button", { name: /^Confirm/ })).toHaveCount(0);
  await expect(upper.getByRole("button", { name: "upper actions" })).toBeVisible();
});

test("the strip for a copy waits before Add when what it would add changes", async ({ page }) => {
  await page.goto("/settings/connectors");
  await expect(page.getByTestId("shared-servers")).toContainText("No shared servers yet");
  await page.evaluate(async () => {
    await window.gramMock!.addConnector({
      scope: "user",
      name: "tracker",
      config: { type: "http", url: "https://tracker.example.invalid/mcp" },
      targets: ["claude"],
    });
    await window.gramMock!.addConnector({
      scope: "user",
      name: "tracker",
      config: { type: "stdio", command: "/opt/tools/tracker-bridge", args: ["--sync"] },
      targets: ["codex"],
    });
  });
  await page.getByRole("button", { name: "Refresh connectors" }).click();
  const row = page.getByRole("row", { name: "tracker" });
  await row.getByRole("button", { name: "Use for every agent…" }).click();
  const strip = row.getByRole("group", { name: "Use tracker for every agent" });
  await expect(strip).toContainText("as Claude Code’s config has it");
  await expect(strip.getByRole("button", { name: "Add for every agent" })).toBeEnabled();

  // Claude Code's copy gains a key past Gram: the open strip now offers Codex's program.
  await page.evaluate(async () => {
    await window.gramMock!.removeConnector({ name: "tracker", scope: "user", target: "claude" });
    await window.gramMock!.addConnector({
      scope: "user",
      name: "tracker",
      config: {
        type: "http",
        url: "https://tracker.example.invalid/mcp",
        headers: { Authorization: "Bearer synthetic" },
      },
      targets: ["claude"],
    });
  });
  await page.getByRole("button", { name: "Refresh connectors" }).click();
  await expect(strip).toContainText("as Codex’s config has it");
  await expect(strip).toContainText("/opt/tools/tracker-bridge --sync");
  const add = strip.getByRole("button", { name: "Add for every agent" });
  await expect(add).toBeDisabled();
  await expect(add).toBeEnabled();
});
