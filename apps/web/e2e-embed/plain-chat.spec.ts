import { expect, test } from "@playwright/test";

// A thread a page shows as a plain chat (`ShellThread`'s `view`): only what the person was told.

interface Embedded {
  readonly embed: { navigate(to: string): Promise<void> };
}

test("a thread inside a page can be a plain chat, with a way to what the agent did", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/govern/plain/page-answered?plain-chats");
  const thread = page.getByTestId("shell-thread");
  await expect(thread.getByText("How many orders are open?")).toBeVisible();
  await expect(thread.getByTestId("sent-message")).toHaveText(
    "42 orders are open. Three of them are late.",
  );
  await expect(thread.getByTestId("tool-card")).toHaveCount(0);
  await expect(thread.getByText("I've told them.")).toHaveCount(0);

  await page.getByRole("button", { name: "Show details" }).click();
  await expect(thread.getByText("orders --open --count")).toBeVisible();
  await expect(thread.getByTestId("sent-message")).toBeVisible();

  // An agent that stopped without a word: the chat says so, and leads to what it did.
  await page.evaluate(() =>
    (window as unknown as Embedded).embed.navigate("/govern/plain/page-silent"),
  );
  await page.getByRole("button", { name: "Show less" }).click();
  await expect(thread.getByTestId("silent-turn")).toContainText(
    "The agent stopped without sending an answer.",
  );
  await thread.getByRole("button", { name: "Show what it did" }).click();
  await expect(thread.getByText("orders --late")).toBeVisible();
  expect(errors).toEqual([]);
});
