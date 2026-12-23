import { expect, test, type Page } from "@playwright/test";

// The companion a hosted server keeps, as this computer's companion: the same conversation and
// work the person has there, what they send, and what shows when it can't be reached.

const turnOn = async (page: Page) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.evaluate(() => window.gramMock!.simulateHostedCompanion());
  await page.getByTestId("companion-enter").click();
  const setup = page.getByTestId("companion-setup");
  const tile = setup.getByTestId("companion-setup-hosted");
  await expect(tile).toHaveAttribute("aria-checked", "true");
  await expect(tile).toContainText("Acme on Example");
  await setup.getByTestId("companion-setup-on").click();
  await expect(setup).toHaveCount(0);
};

const openChat = async (page: Page) => {
  const bubble = page.getByTestId("companion-bubble");
  if ((await bubble.count()) === 0) await page.getByTestId("companion-avatar").click();
  await expect(bubble).toBeVisible();
  return bubble;
};

const scene = (page: Page, next: object) =>
  page.evaluate((change) => window.gramMock!.simulateHostedCompanion(change), next);

test("setup offers the companion the person already has, and its conversation and work come along", async ({
  page,
}) => {
  await turnOn(page);
  await expect(page.getByTestId("companion-avatar")).toHaveAccessibleName(/1 ask waiting/u);
  const bubble = await openChat(page);
  await expect(bubble.getByRole("heading", { name: "Juno" })).toBeVisible();
  await expect(bubble.getByTestId("companion-headline")).toHaveText("One thing needs you");
  await expect(bubble.getByTestId("companion-message-from")).toHaveText("From Bookkeeping");
  await expect(bubble.getByTestId("companion-hosted-reply")).toContainText("14 invoices");
  await expect(bubble.getByTestId("companion-hosted-needs")).toContainText(
    "Send the September invoices to 14 customers",
  );

  await bubble.getByRole("tab", { name: "Chat" }).press("ArrowRight");
  await expect(bubble.getByRole("tab", { name: "Work" })).toBeFocused();
  const groups = bubble.getByTestId("companion-work-group");
  await expect(groups).toHaveCount(4);
  await expect(groups.getByRole("heading")).toHaveText([
    /Needs you/u,
    /Working now/u,
    /Coming up/u,
    /Finished/u,
  ]);
  await expect(groups.nth(1)).toContainText("3 of 5");

  await page.reload();
  const again = await openChat(page);
  await expect(again.getByRole("heading", { name: "Juno" })).toBeVisible();
  await expect(again.getByTestId("companion-headline")).toHaveText("One thing needs you");
});

test("a message shows at once and is answered; one that isn't taken stays, with why, and goes again as the same", async ({
  page,
}) => {
  await turnOn(page);
  const bubble = await openChat(page);
  const input = bubble.getByLabel("Message Juno");
  await expect(input).toBeFocused();
  await input.fill("Send me the total");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(bubble.getByTestId("companion-hosted-reply").last()).toContainText(
    "On it: Send me the total",
  );
  await expect(bubble.getByTestId("companion-own").getByText("Send me the total")).toHaveCount(1);

  await scene(page, { refuses: "Example is away." });
  await input.fill("And the outliers");
  await input.press("Enter");
  const unsent = bubble.getByTestId("companion-unsent");
  await expect(unsent).toContainText("Not sent: Example is away.");
  await scene(page, {});
  await unsent.getByRole("button", { name: "Try again" }).click();
  await expect(unsent).toHaveCount(0);
  await expect(bubble.getByTestId("companion-hosted-reply").last()).toContainText(
    "On it: And the outliers",
  );
  const keys = await page.evaluate(() =>
    window
      .gramMock!.hostedCompanionTold.filter((say) => say.text === "And the outliers")
      .map((say) => say.key),
  );
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(1);
});

test("before its conversation is in, what is typed waits in the box; another account finds none of it", async ({
  page,
}) => {
  await turnOn(page);
  const bubble = await openChat(page);
  const input = bubble.getByLabel("Message Juno");
  const send = bubble.getByRole("button", { name: "Send" });
  await scene(page, { problem: { kind: "signIn", text: "You're signed out of Example." } });
  const box = bubble.locator("#companion-input");
  await box.fill("yes");
  const blocked = bubble.getByRole("button", { name: "Send", exact: true, includeHidden: true });
  await expect(blocked).toBeDisabled();
  await expect(blocked).toBeHidden();
  await box.press("Enter");
  await expect(box).toHaveValue("yes");

  await scene(page, {});
  await expect(send).toBeEnabled();
  await input.press("Enter");
  await expect(bubble.getByTestId("companion-hosted-reply").last()).toContainText("On it: yes");

  await input.fill("Only for me");
  await scene(page, { problem: { kind: "signIn", text: "You're signed out of Example." } });
  await scene(page, { account: "account-bo" });
  await expect(input).toHaveValue("");
});

test("when its server can't be reached it keeps what it last said, and signed out it shows none of it", async ({
  page,
}) => {
  await turnOn(page);
  const bubble = await openChat(page);
  await scene(page, { problem: { kind: "offline", text: "Can't reach Example." } });
  const problem = bubble.getByTestId("companion-problem");
  await expect(problem).toContainText("Can't reach Example. This is what it last said.");
  await expect(bubble.getByTestId("companion-hosted-reply")).toBeVisible();

  await scene(page, {
    problem: { kind: "signIn", text: "You're signed out of Example." },
  });
  await expect(problem).toContainText("You're signed out of Example.");
  await expect(bubble.getByTestId("companion-hosted-reply")).toHaveCount(0);
  await expect(bubble.getByTestId("companion-hosted-needs")).toHaveCount(0);
  await expect(page.getByTestId("companion-avatar")).not.toHaveAccessibleName(/waiting/u);
  await expect(problem.getByRole("button", { name: "Change who answers" })).toBeVisible();
  await problem.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/settings\/hosted-servers/u);
});

test("reading back stays put while messages come, and Jump to latest goes down to them", async ({
  page,
}) => {
  await turnOn(page);
  const bubble = await openChat(page);
  const messages = Array.from({ length: 30 }, (_, index) => ({
    id: `long-${index}`,
    role: index % 2 === 0 ? "user" : "assistant",
    at: "2026-10-01T08:00:00.000Z",
    text: `Message ${index}`,
  }));
  await scene(page, { conversation: { messages } });
  const log = bubble.getByTestId("companion-history");
  await expect(log.getByText("Message 29")).toBeInViewport();
  await log.hover();
  await page.mouse.wheel(0, -400);
  const top = () => log.evaluate((element) => element.scrollTop);
  const end = () =>
    log.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);
  await expect.poll(end).toBeGreaterThan(200);
  const before = await top();

  await scene(page, {
    conversation: {
      messages: [
        ...messages,
        { id: "newest", role: "assistant", at: "2026-10-01T08:01:00.000Z", text: "The newest one" },
      ],
    },
  });
  const jump = bubble.getByTestId("companion-newest");
  await expect(jump).toBeVisible();
  expect(await top()).toBe(before);
  await jump.click();
  await expect(log.getByText("The newest one")).toBeInViewport();
  await expect(jump).toHaveCount(0);
});

test("a check the companion made on its own is one line, never its instructions as the person's words", async ({
  page,
}) => {
  await turnOn(page);
  const bubble = await openChat(page);
  const at = "2026-10-01T09:00:00.000Z";
  await scene(page, {
    conversation: {
      messages: [
        { id: "c-1", role: "user", at, text: "Go on with step 2 of 4", automatic: true },
        { id: "c-2", role: "assistant", at, text: "The bank lines are matched." },
      ],
    },
  });
  await expect(bubble.getByTestId("companion-own-check")).toHaveText("Juno checked on its work");
  await expect(bubble.getByTestId("companion-hosted-reply")).toHaveText(
    "The bank lines are matched.",
  );
  await expect(bubble).not.toContainText("Go on with step 2 of 4");
  await expect(bubble.getByTestId("companion-own")).toHaveCount(0);
});

test("a conversation that stopped says so whole, and its unanswered message can go again", async ({
  page,
}) => {
  await turnOn(page);
  const bubble = await openChat(page);
  const text = "The conversation stopped. A new message starts it again.";
  const at = "2026-10-01T09:00:00.000Z";
  await scene(page, {
    view: { headline: { pose: "error", text }, needs: [] },
    conversation: { messages: [{ id: "s-1", role: "user", at, text: "Chase the last receipt" }] },
  });
  const headline = bubble.getByTestId("companion-headline");
  await expect(headline).toHaveText(text);
  expect(await headline.evaluate((line) => line.scrollWidth <= line.clientWidth)).toBe(true);
  await bubble.getByRole("button", { name: "Send it again" }).click();
  await expect(bubble.getByTestId("companion-hosted-reply")).toContainText(
    "On it: Chase the last receipt",
  );
  await expect(bubble.getByRole("button", { name: "Send it again" })).toHaveCount(0);
});

test("Customize turns to a workspace's orchestrator and back, and takes the look from the server", async ({
  page,
}) => {
  await turnOn(page);
  await expect(page.getByTestId("companion-avatar")).toBeVisible();
  await openChat(page);
  await page.getByTestId("companion-avatar").click({ button: "right" });
  const customize = page.getByTestId("companion-customize");
  await expect(customize.getByTestId("companion-hosted-look")).toContainText("as set on Example");
  const choices = customize.getByTestId("companion-workspace");
  await expect(choices.first()).toHaveText("Acme on Example");
  await expect(choices.first()).toHaveAttribute("aria-checked", "true");
  await customize.locator("[data-workspace-id='*']").click();
  await expect(choices.first()).toHaveAttribute("aria-checked", "false");
  await expect(customize.getByTestId("companion-hosted-look")).toHaveCount(0);
  await choices.first().click();
  await expect(choices.first()).toHaveAttribute("aria-checked", "true");
});

test("with no workspace or thread here, the shortcut offers the hosted companion instead of a dead end", async ({
  page,
}) => {
  await page.addInitScript(() => sessionStorage.setItem("gram.mock.fresh", "1"));
  await page.goto("/");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.evaluate(() => window.gramMock!.simulateHostedCompanion());
  await page.keyboard.press("ControlOrMeta+Alt+6");
  const bubble = await openChat(page);
  const none = bubble.getByTestId("companion-none");
  await expect(none).toContainText("Pick who answers here.");
  await expect(none.getByRole("button", { name: "Add a workspace" })).toBeVisible();
  await none.getByRole("button", { name: "Acme on Example" }).click();
  await expect(
    page.getByTestId("companion-bubble").getByRole("heading", { name: "Juno" }),
  ).toBeVisible();
});

test("a companion its server no longer gives says so and leads to who else can answer", async ({
  page,
}) => {
  await turnOn(page);
  const bubble = await openChat(page);
  await scene(page, {
    problem: { kind: "refused", text: "That workspace isn't one of yours there." },
  });
  const problem = bubble.getByTestId("companion-problem");
  await expect(problem).toContainText("That workspace isn't one of yours there.");
  await problem.getByRole("button", { name: "Change who answers" }).click();
  await expect(
    page.getByTestId("companion-customize").getByTestId("companion-workspace").first(),
  ).toBeVisible();
});
