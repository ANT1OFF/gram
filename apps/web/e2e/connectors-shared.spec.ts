import { expect, test } from "@playwright/test";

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
