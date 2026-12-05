import { expect, test, type Locator, type Page } from "@playwright/test";

import { seedTheme } from "./seed-theme";
import { motionDone } from "./settled";
import { shot } from "./shots";

// Keys and sign-ins on the servers Gram gives every agent, in Settings → Connectors, against the
// mock's synthetic servers. With `GRAM_E2E_SHOTS` set, pictures go to
// e2e/__screenshots__/shared-credentials/.

const DIR = "e2e/__screenshots__/shared-credentials";

const THEMES = {
  dark: { palette: "neutral-dark", mode: "dark", motion: "off" },
  light: { palette: "neutral", mode: "light", motion: "off" },
} as const;

const KEY = "synthetic-key-6f1c2a9d";

const add = async (page: Page, text: string, name: string): Promise<Locator> => {
  const shared = page.getByTestId("shared-servers");
  const field = shared.getByRole("textbox", { name: "Server URL or command" });
  await field.fill(text);
  await field.press("Enter");
  const row = shared.getByRole("listitem", { name, exact: true });
  await expect(row).toHaveAttribute("data-status", "confirmed");
  return row;
};

const menu = async (page: Page, row: Locator, name: string, item: string) => {
  await row.getByRole("button", { name: `${name} actions` }).click();
  await page.getByRole("menuitem", { name: item }).click();
};

const turnOnSignIn = async (page: Page, row: Locator, name: string) => {
  await menu(page, row, name, "Sign in with OAuth…");
  const change = row.getByRole("group", { name: `Sign in to ${name} with OAuth` });
  await expect(change).toContainText(`no agent gets ${name} until you have signed in`);
  await expect(change.getByRole("list", { name: "What Gram saves" })).toContainText(
    "Reached through Gram, which signs in to it",
  );
  await change.getByRole("button", { name: "Save and sign in" }).click();
};

const reread = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));

test("keeps a key a server reads, never shows it again, and says when the server refuses it", async ({
  page,
}) => {
  await page.goto("/settings/connectors");
  await expect(page.getByTestId("shared-servers")).toContainText("No shared servers yet");
  const search = await add(page, "https://mcp.example.invalid/search/mcp", "search");
  await menu(page, search, "search", "Add a key…");
  const strip = search.getByRole("form", { name: "Add a key to search" });
  await expect(strip).toContainText("under 8 characters");
  await strip.getByRole("textbox", { name: "Header name" }).fill("Host");
  await expect(strip.getByRole("alert")).toContainText("Gram sets Host itself");
  await strip.getByRole("textbox", { name: "Header name" }).fill("X-Api-Key");
  await expect(strip).toContainText("sends it only to mcp.example.invalid");
  await expect(strip.getByRole("list", { name: "What Gram saves" })).toContainText(
    "Reached through Gram, which adds x-api-key from its key store",
  );
  await expect(strip).toContainText("To undo, choose Remove X-Api-Key from its menu");
  await strip.getByLabel("Value of X-Api-Key").fill(KEY);
  await strip.getByRole("button", { name: "Keep" }).click();
  await expect(strip).toBeHidden();
  const credential = search.getByTestId("shared-server-credential");
  await expect(credential).toHaveText("Gram adds x-api-key from its key store");
  await expect(page.locator("body")).not.toContainText(KEY);
  await expect(search.getByTestId("shared-server-not-given")).toContainText(
    "Not given to OpenCode or Claude Code before 2.1.330",
  );

  await page.evaluate(() =>
    window.gramMock!.answerSharedServer("https://mcp.example.invalid/search/mcp", "refused"),
  );
  await reread(page);
  await expect(credential).toContainText("The server refused its key");
  await search.getByRole("button", { name: "Replace key for search" }).click();
  const replace = search.getByRole("form", { name: "Replace x-api-key for search" });
  await replace.getByLabel("Value of x-api-key").fill("synthetic-key-é");
  await expect(replace.getByRole("alert")).toContainText("plain ASCII");
  await replace.getByLabel("Value of x-api-key").fill(`${KEY}-2`);
  await replace.getByRole("button", { name: "Replace" }).click();
  await expect(credential).toHaveText("Gram adds x-api-key from its key store");

  // Removing the key undoes adding it: the server is as it was, and no agent waits for a key.
  await menu(page, search, "search", "Remove x-api-key…");
  const remove = search.getByRole("group", { name: "Remove x-api-key from search" });
  await expect(remove.getByRole("list", { name: "What Gram saves" })).toContainText(
    "Gets no values from Gram",
  );
  await remove.getByRole("button", { name: "Remove x-api-key" }).click();
  await expect(credential).toBeHidden();
  await expect(search.getByTestId("shared-server-not-given")).toBeHidden();
});

test("keeps a half-added key's name, and Keep then sets its value alone", async ({ page }) => {
  await page.goto("/settings/connectors");
  const search = await add(page, "https://mcp.example.invalid/search/mcp", "search");
  await menu(page, search, "search", "Add a key…");
  const strip = search.getByRole("form", { name: "Add a key to search" });
  await page.evaluate(() => window.gramMock!.lockSharedKeyStore());
  await strip.getByRole("textbox", { name: "Header name" }).fill("X-Api-Key");
  await strip.getByLabel("Value of X-Api-Key").fill(KEY);
  await strip.getByRole("button", { name: "Keep" }).click();
  const retry = search.getByRole("form", { name: "Set X-Api-Key for search" });
  await expect(retry.getByRole("alert")).toContainText("couldn't keep that value");
  await expect(retry).toContainText("search now takes X-Api-Key and waits for its value");
  await page.evaluate(() => window.gramMock!.lockSharedKeyStore(false));
  await retry.getByRole("button", { name: "Keep" }).click();
  await expect(retry).toBeHidden();
  await expect(search.getByTestId("shared-server-credential")).toHaveText(
    "Gram adds x-api-key from its key store",
  );
});

test("says what becomes of a kept key when a server is removed or changed outside Gram", async ({
  page,
}) => {
  await page.goto("/settings/connectors");
  const search = await add(page, "https://mcp.example.invalid/search/mcp", "search");
  await menu(page, search, "search", "Add a key…");
  const strip = search.getByRole("form", { name: "Add a key to search" });
  await strip.getByRole("textbox", { name: "Header name" }).fill("X-Api-Key");
  await strip.getByLabel("Value of X-Api-Key").fill(KEY);
  await strip.getByRole("button", { name: "Keep" }).click();
  await expect(strip).toBeHidden();
  await page.evaluate(() =>
    window.gramMock!.plantSharedServer({
      name: "search",
      server: {
        type: "http",
        url: "https://elsewhere.example.invalid/mcp",
        headers: ["X-Api-Key"],
      },
    }),
  );
  await reread(page);
  await expect(search).toHaveAttribute("data-status", "changed");
  await expect(search).toContainText(
    "Its address changed, so Gram forgets its keys for the old address at its next save",
  );
  // As it says: the next save of anything forgets the old address's key, so putting the old
  // address back leaves it waiting for a key.
  await add(page, "https://mcp.example.invalid/docs/mcp", "docs");
  await page.evaluate(() =>
    window.gramMock!.plantSharedServer({
      name: "search",
      server: {
        type: "http",
        url: "https://mcp.example.invalid/search/mcp",
        headers: ["X-Api-Key"],
      },
    }),
  );
  await reread(page);
  await expect(search).toHaveAttribute("data-status", "confirmed");
  await expect(search.getByTestId("shared-server-credential")).toContainText("Needs X-Api-Key");
  await search.getByRole("button", { name: "search actions" }).click();
  await page.getByRole("menuitem", { name: "Remove…" }).click();
  await expect(search.getByRole("group", { name: "Remove search" })).toContainText(
    "Gram forgets its keys.",
  );
});

test("signs in once, naming where before the browser opens, and signs out", async ({ page }) => {
  await page.goto("/settings/connectors");
  const tracker = await add(page, "https://mcp.example.invalid/tracker/mcp", "tracker");
  await turnOnSignIn(page, tracker, "tracker");
  const signIn = tracker.getByRole("group", { name: "Sign in to tracker" });
  await expect(signIn).toContainText("tracker signs in at auth.example.invalid");
  await expect(signIn).toContainText("That isn’t mcp.example.invalid itself");
  await signIn.getByRole("button", { name: "Open sign-in page" }).click();
  await expect(signIn).toBeHidden();
  const credential = tracker.getByTestId("shared-server-credential");
  await expect(credential).toHaveText("Signed in at auth.example.invalid");

  await menu(page, tracker, "tracker", "Sign out…");
  const out = tracker.getByRole("group", { name: "Sign out of tracker" });
  await expect(out).toContainText("revokes its access at auth.example.invalid");
  await out.getByRole("button", { name: "Sign out" }).click();
  await expect(credential).toContainText("Needs you to sign in once");
  await expect(tracker.getByTestId("shared-server-not-revoked")).toHaveCount(0);
  await expect(tracker.getByRole("button", { name: "Sign in for tracker" })).toBeVisible();

  // Where the sign-in service doesn't confirm it revoked Gram's access, the row says so.
  await page.evaluate(() => window.gramMock!.refuseSharedRevoke());
  await tracker.getByRole("button", { name: "Sign in for tracker" }).click();
  await tracker.getByRole("button", { name: "Open sign-in page" }).click();
  await expect(credential).toHaveText("Signed in at auth.example.invalid");
  await menu(page, tracker, "tracker", "Sign out…");
  await tracker.getByRole("button", { name: "Sign out" }).click();
  await expect(tracker.getByTestId("shared-server-not-revoked")).toContainText(
    "auth.example.invalid didn’t confirm it revoked Gram’s access",
  );

  // Stopping OAuth undoes turning it on.
  await menu(page, tracker, "tracker", "Stop signing in with OAuth…");
  await tracker.getByRole("button", { name: "Stop signing in" }).click();
  await expect(credential).toBeHidden();
});

test("says where removing a server signed in to didn't revoke Gram's access", async ({ page }) => {
  await page.goto("/settings/connectors");
  const tracker = await add(page, "https://mcp.example.invalid/tracker/mcp", "tracker");
  await turnOnSignIn(page, tracker, "tracker");
  await tracker.getByRole("button", { name: "Open sign-in page" }).click();
  await page.evaluate(() => window.gramMock!.refuseSharedRevoke());
  await tracker.getByRole("button", { name: "tracker actions" }).click();
  await page.getByRole("menuitem", { name: "Remove…" }).click();
  const confirm = tracker.getByRole("group", { name: "Remove tracker" });
  await expect(confirm).toContainText("Gram forgets its sign-in, signing out and revoking");
  await confirm.getByRole("button", { name: "Remove server" }).click();
  await expect(
    page.getByTestId("shared-servers").getByTestId("shared-server-not-revoked"),
  ).toContainText("Gram signed out of tracker here, but auth.example.invalid didn’t confirm");
});

test("asks for a client where the server lets Gram register none, for that issuer alone", async ({
  page,
}) => {
  await page.goto("/settings/connectors");
  const wiki = await add(page, "https://byo.example.invalid/wiki/mcp", "wiki");
  await turnOnSignIn(page, wiki, "wiki");
  const client = wiki.getByRole("form", { name: "Client for wiki" });
  await expect(client).toContainText("doesn’t let Gram register itself");
  await expect(client).toContainText("http://127.0.0.1/callback");
  await expect(client).toContainText(
    "Gram sends them only to the sign-in service at auth.example.invalid",
  );
  await client.getByRole("textbox", { name: "Client ID" }).fill("synthetic-client");
  await client.getByLabel("Client secret (if any)").fill("synthetic-client-secret");
  await client.getByRole("button", { name: "Sign in with this client" }).click();
  const signIn = wiki.getByRole("group", { name: "Sign in to wiki" });
  await signIn.getByRole("button", { name: "Open sign-in page" }).click();
  await expect(wiki.getByTestId("shared-server-credential")).toHaveText(
    "Signed in at auth.example.invalid",
  );
  await expect(page.locator("body")).not.toContainText("synthetic-client-secret");
});

test("names a look-alike issuer by its xn-- host, never as it would render", async ({ page }) => {
  await page.goto("/settings/connectors");
  const notes = await add(page, "https://byo-idn.example.invalid/notes/mcp", "notes");
  await turnOnSignIn(page, notes, "notes");
  const client = notes.getByRole("form", { name: "Client for notes" });
  await expect(client).toContainText("xn--uth-5cd.example.invalid");
  await expect(client).not.toContainText("\u0430uth");
  await expect(client.getByTestId("shared-sign-in-lookalike")).toContainText("another script");
  await expect(client).toContainText("That isn’t byo-idn.example.invalid itself");
});

test("says a program's values go only to trusted folders, and that it can't read its key store", async ({
  page,
}) => {
  await page.goto("/settings/connectors");
  const lint = await add(page, "npx -y @example/lint-mcp", "lint");
  await menu(page, lint, "lint", "Add a value…");
  const strip = lint.getByRole("form", { name: "Add a value to lint" });
  await strip.getByRole("textbox", { name: "Variable name" }).fill("LINT_TOKEN");
  await strip.getByLabel("Value of LINT_TOKEN").fill(KEY);
  await strip.getByRole("button", { name: "Keep" }).click();
  await expect(lint.getByTestId("shared-server-credential")).toHaveText(
    "Gets LINT_TOKEN from Gram's key store",
  );
  const notGiven = lint.getByTestId("shared-server-not-given");
  await expect(notGiven).toContainText("nor in folders you haven't said you trust");
  await notGiven.locator("summary").click();
  await expect(notGiven).toContainText("prefers a folder's own copy");

  await page.evaluate(() => window.gramMock!.lockSharedKeyStore());
  await reread(page);
  await expect(lint.getByTestId("shared-server-credential")).toContainText(
    "Gram can't read its key store",
  );
});

for (const mode of ["dark", "light"] as const) {
  test(`pictures of keys and sign-ins, ${mode}`, async ({ page }) => {
    test.skip(process.env["GRAM_E2E_SHOTS"] === undefined, "pictures only");
    await seedTheme(page, THEMES[mode]);
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto("/settings/connectors");
    const search = await add(page, "https://mcp.example.invalid/search/mcp", "search");
    await menu(page, search, "search", "Add a key…");
    const strip = search.getByRole("form", { name: "Add a key to search" });
    await strip.getByRole("textbox", { name: "Header name" }).fill("X-Api-Key");
    await strip.getByLabel("Value of X-Api-Key").fill(KEY);
    await strip.getByRole("button", { name: "Keep" }).click();
    const tracker = await add(page, "https://mcp.example.invalid/tracker/mcp", "tracker");
    await turnOnSignIn(page, tracker, "tracker");
    await tracker
      .getByRole("group", { name: "Sign in to tracker" })
      .getByText("signs in at")
      .waitFor();
    const wiki = await add(page, "https://byo.example.invalid/wiki/mcp", "wiki");
    await turnOnSignIn(page, wiki, "wiki");
    await wiki.getByRole("form", { name: "Client for wiki" }).waitFor();
    const lint = await add(page, "npx -y @example/lint-mcp", "lint");
    await menu(page, lint, "lint", "Add a value…");
    await lint.getByRole("textbox", { name: "Variable name" }).fill("LINT_TOKEN");
    await lint.getByLabel("Value of LINT_TOKEN").fill(KEY);
    await lint.getByRole("button", { name: "Keep" }).click();
    await lint.getByTestId("shared-server-not-given").locator("summary").click();
    await add(page, "https://mcp.example.invalid/docs/mcp", "docs");
    await page.evaluate(() =>
      window.gramMock!.answerSharedServer("https://mcp.example.invalid/search/mcp", "refused"),
    );
    await reread(page);
    await expect(search.getByTestId("shared-server-credential")).toContainText("refused");
    await motionDone(page);
    await shot(page.getByTestId("shared-servers"), { path: `${DIR}/${mode}-rows.png` });
    await menu(page, search, "search", "Replace x-api-key…");
    await motionDone(page);
    await shot(search, { path: `${DIR}/${mode}-replace-key.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await motionDone(page);
    for (const [row, name] of [
      [search, "search"],
      [tracker, "tracker"],
      [wiki, "wiki"],
      [lint, "lint"],
    ] as const) {
      await row.scrollIntoViewIfNeeded();
      await shot(row, { path: `${DIR}/${mode}-phone-${name}.png` });
    }
  });
}

test("keeps a typed key and client secret out of the page's markup", async ({ page }) => {
  await page.goto("/settings/connectors");
  const search = await add(page, "https://mcp.example.invalid/search/mcp", "search");
  await menu(page, search, "search", "Add a key…");
  const strip = search.getByRole("form", { name: "Add a key to search" });
  await strip.getByRole("textbox", { name: "Header name" }).fill("X-Api-Key");
  const key = strip.getByLabel("Value of X-Api-Key");
  await key.pressSequentially(KEY);
  await expect(key).toHaveValue(KEY);
  expect(await key.getAttribute("value")).toBeNull();
  expect(await page.content()).not.toContain(KEY);
  await strip.getByRole("button", { name: "Keep" }).click();
  await expect(strip).toBeHidden();

  const wiki = await add(page, "https://byo.example.invalid/wiki/mcp", "wiki");
  await turnOnSignIn(page, wiki, "wiki");
  const client = wiki.getByRole("form", { name: "Client for wiki" });
  const secret = client.getByLabel("Client secret (if any)");
  await secret.pressSequentially("synthetic-client-secret");
  expect(await secret.getAttribute("value")).toBeNull();
  expect(await page.content()).not.toContain("synthetic-client-secret");
});

test("says a revocation went unconfirmed whichever save signed out, and keeps saying it", async ({
  page,
}) => {
  await page.goto("/settings/connectors");
  const docs = await add(page, "https://mcp.example.invalid/docs/mcp", "docs");
  const tracker = await add(page, "https://mcp.example.invalid/tracker/mcp", "tracker");
  await turnOnSignIn(page, tracker, "tracker");
  await tracker.getByRole("button", { name: "Open sign-in page" }).click();
  await expect(tracker.getByTestId("shared-server-credential")).toHaveText(
    "Signed in at auth.example.invalid",
  );
  await page.evaluate(() => {
    window.gramMock!.refuseSharedRevoke();
    window.gramMock!.plantSharedServer({
      name: "tracker",
      server: { type: "http", url: "https://mcp.example.invalid/tracker/v2/mcp", oauth: true },
    });
  });
  await reread(page);
  await expect(tracker).toHaveAttribute("data-status", "changed");
  // An unrelated save, from the agents menu, signs out of the address the person no longer has.
  await docs.getByRole("button", { name: "Agents for docs: Every agent" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Codex" }).click();
  await page.keyboard.press("Escape");
  // The row is unconfirmed now, so the list says it above the rows.
  const told = page.getByTestId("shared-servers").getByTestId("shared-server-not-revoked");
  await expect(told).toContainText("auth.example.invalid didn’t confirm it revoked Gram’s access");
  // Removing the row above re-keys this one; what it was told stays.
  await docs.getByRole("button", { name: "docs actions" }).click();
  await page.getByRole("menuitem", { name: "Remove…" }).click();
  await docs.getByRole("button", { name: "Remove server" }).click();
  await expect(docs).toBeHidden();
  await expect(told).toBeVisible();
  await told.getByRole("button", { name: "Dismiss" }).click();
  await expect(told).toBeHidden();
});

test("waits for a save already running before saving a change of its own", async ({ page }) => {
  await page.goto("/settings/connectors");
  const tracker = await add(page, "https://mcp.example.invalid/tracker/mcp", "tracker");
  await menu(page, tracker, "tracker", "Sign in with OAuth…");
  const change = tracker.getByRole("group", { name: "Sign in to tracker with OAuth" });
  const save = change.getByRole("button", { name: "Save and sign in" });
  await expect(save).toBeEnabled();
  await page.evaluate(() => window.gramMock!.holdSharedSaves(true));
  await tracker.getByRole("button", { name: "Agents for tracker: Every agent" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Codex" }).click();
  await page.keyboard.press("Escape");
  await expect(save).toBeDisabled();
  await page.evaluate(() => window.gramMock!.holdSharedSaves(false));
  await expect(save).toBeEnabled();
  await save.click();
  await expect(tracker.getByRole("group", { name: "Sign in to tracker" })).toBeVisible();
});

test("wraps a long sign-in address on a phone instead of clipping it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings/connectors");
  const tracker = await add(page, "https://realm.example.invalid/tracker/mcp", "tracker");
  await turnOnSignIn(page, tracker, "tracker");
  const signIn = tracker.getByRole("group", { name: "Sign in to tracker" });
  await expect(signIn).toContainText("averyveryverylongtenantname");
  const fits = (locator: typeof signIn) =>
    locator.evaluate((element) => element.scrollWidth <= element.clientWidth);
  expect(await fits(signIn)).toBe(true);
  await signIn.getByRole("button", { name: "Open sign-in page" }).click();
  const credential = tracker.getByTestId("shared-server-credential");
  await expect(credential).toContainText("protocol/openidconnect");
  expect(await fits(tracker)).toBe(true);
});
