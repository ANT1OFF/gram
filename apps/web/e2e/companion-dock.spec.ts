import { expect, test, type Page } from "@playwright/test";

/**
 * The companion's approvals, docked one at a time above the composer: what they show, what answers
 * them and what never does, and the draft they leave alone. Every request here is synthetic.
 */

const DRAFT = "and check the phone lay";

interface Sent {
  readonly threadId: string;
  readonly requestId: string;
  readonly decision?: string;
  readonly scope?: string;
}

const open = async (page: Page) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  // The chat opened here plays a script that asks for its own approval and sets its status as it
  // goes. Stop it, so every approval in the dock is one the test put there.
  await page.evaluate(async () => {
    const mock = window.gramMock!;
    await mock.interrupt("t-flaky" as never);
    await mock.turnEnded("t-flaky" as never);
  });
  await page.evaluate(() => {
    const mock = window.gramMock!;
    const record = window as unknown as {
      sent: Sent[];
      shown: unknown[];
      said: unknown[];
      failNext: number;
    };
    record.sent = [];
    record.shown = [];
    record.said = [];
    record.failNext = 0;
    const say = mock.send.bind(mock);
    mock.send = (threadId, input) => {
      record.said.push(input.text);
      return say(threadId, input);
    };
    // The mock's `respondMany` passes each answer on to `respond` without its `shown`: keep it here.
    const shownOf = new Map<string, unknown>();
    const respondMany = mock.respondMany.bind(mock);
    mock.respondMany = (answers) => {
      for (const each of answers) shownOf.set(each.requestId, each.shown);
      return respondMany(answers);
    };
    const respond = mock.respond.bind(mock);
    mock.respond = async (threadId, requestId, answer, ...rest) => {
      const shown = rest[0] ?? shownOf.get(requestId);
      shownOf.delete(requestId);
      if (record.failNext > 0) {
        record.failNext -= 1;
        throw new Error("The connection dropped.");
      }
      record.shown.push(shown);
      record.sent.push({
        threadId,
        requestId,
        ...(answer.kind === "approval" ? { decision: answer.decision, scope: answer.scope } : {}),
      });
      return respond(threadId, requestId, answer, ...rest);
    };
  });
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByTestId("companion-avatar").click();
  await expect(page.getByTestId("companion-bubble")).toBeVisible();
};

const sent = (page: Page) => page.evaluate(() => (window as unknown as { sent: Sent[] }).sent);

/** The words the composer sent to a chat. */
const said = (page: Page) => page.evaluate(() => (window as unknown as { said: unknown[] }).said);

/** The `shown` key each answer named, in the order they went. */
const shownSent = (page: Page) =>
  page.evaluate(() => (window as unknown as { shown: unknown[] }).shown);

const approve = (
  page: Page,
  id: string,
  input: Record<string, unknown>,
  more = {},
  threadId = "t-flaky",
) =>
  page.evaluate(
    ([requestId, given, extra, thread]) =>
      void window.gramMock!.simulateRequest(
        thread as never,
        {
          kind: "approval",
          id: requestId,
          toolName: "Bash",
          displayName: "Bash",
          input: given,
          suggestions: [],
          ...extra,
        } as never,
      ),
    [id, input, more, threadId] as const,
  );

const failNext = (page: Page, count = 1) =>
  page.evaluate((n) => {
    (window as unknown as { failNext: number }).failNext = n;
  }, count);

/** A worker of its own workspace, whose equal requests fold into one ask. */
const workerOf = (page: Page, slug: string) =>
  page.evaluate(async (name) => {
    const mock = window.gramMock!;
    const [home] = await mock.listProjects();
    const space = await mock.saveWorkspace({
      name: `${name} layer`,
      projectIds: [home!.id],
      homeProjectId: home!.id,
    });
    await mock.openOrchestrator({ workspaceId: space.workspace.id });
    return (await mock.simulateBrief(space.workspace.id, name, name)).id;
  }, slug);

/** Requests that arrive in one task, so the dock never holds a smaller version of their group. */
const together = (page: Page, thread: string, ids: readonly string[], input: object) =>
  page.evaluate(
    ([where, all, given]) => {
      for (const id of all) {
        void window.gramMock!.simulateRequest(
          where as never,
          {
            kind: "approval",
            id,
            toolName: "Bash",
            displayName: "Bash",
            input: given,
            suggestions: [],
          } as never,
        );
      }
    },
    [thread, ids, input] as const,
  );

const RULE = {
  suggestions: [
    {
      type: "addRules",
      rules: [{ toolName: "Bash", ruleContent: "git push:*" }],
      behavior: "allow",
      destination: "localSettings",
    },
  ],
};

/** Steps the dock until the card for `requestId` is in front. */
const toCard = async (page: Page, requestId: string) => {
  const dock = page.getByTestId("companion-dock");
  const card = dock.getByTestId("companion-dock-card");
  for (let step = 0; step < 8; step++) {
    if ((await card.getAttribute("data-key"))?.includes(requestId)) return card;
    await dock.getByRole("button", { name: "Next approval" }).click();
  }
  throw new Error(`no card for ${requestId}`);
};

/** The verbs take clicks once the card has settled in place. */
const settled = async (page: Page) =>
  expect(page.getByTestId("companion-dock-verbs").getByRole("button").first()).not.toHaveAttribute(
    "aria-disabled",
    "true",
  );

test("an approval docks above the composer and answers in one click, leaving the draft and its caret", async ({
  page,
}) => {
  await open(page);
  await approve(page, "r-dock-a", { command: "bun run test apps/web/src/auth" });
  const input = page.locator("#companion-input");
  await input.fill(DRAFT);
  await input.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(5, 5));

  const dock = page.getByTestId("companion-dock");
  const card = await toCard(page, "r-dock-a");
  const below = (await dock.boundingBox())!;
  const composer = (await input.boundingBox())!;
  expect(below.y + below.height).toBeLessThanOrEqual(composer.y);
  // The ask stack above the chat keeps questions and plans, never an approval.
  const stacked = page.getByTestId("companion-ask");
  for (const kind of await stacked.evaluateAll((all) =>
    all.map((each) => (each as HTMLElement).dataset["kind"]),
  ))
    expect(kind).not.toBe("approval");

  await expect(card.getByTestId("companion-dock-title")).toHaveText("Runs bun run test.");
  await expect(card).not.toContainText("apps/web/src/auth");
  await card.getByTestId("ask-details").click();
  await expect(card.getByTestId("approval-subject")).toHaveText("bun run test apps/web/src/auth");
  await input.focus();
  await settled(page);
  await card.getByTestId("companion-dock-allow").click();

  await expect(page.getByTestId("companion-receipt").last()).toContainText("Allowed once");
  await expect(page.getByTestId("companion-receipt").last()).toContainText("Runs bun run test.");
  await expect(input).toHaveValue(DRAFT);
  await expect(input).toBeFocused();
  expect(
    await input.evaluate((field: HTMLTextAreaElement) => [
      field.selectionStart,
      field.selectionEnd,
    ]),
  ).toEqual([5, 5]);
  await expect
    .poll(() => sent(page), { timeout: 15_000 })
    .toEqual([{ threadId: "t-flaky", requestId: "r-dock-a", decision: "allow", scope: "once" }]);
});

test("a double click answers one approval: the next card arms before it takes a click", async ({
  page,
}) => {
  await open(page);
  await approve(page, "r-dbl-a", { command: "echo first" });
  await approve(page, "r-dbl-b", { command: "echo second" });
  const card = await toCard(page, "r-dbl-a");
  await settled(page);
  const allow = (await card.getByTestId("companion-dock-allow").boundingBox())!;
  await page.mouse.dblclick(allow.x + allow.width / 2, allow.y + allow.height / 2);

  const next = page.getByTestId("companion-dock-card");
  await expect(next).not.toHaveAttribute("data-key", /r-dbl-a/);
  await expect
    .poll(() => sent(page), { timeout: 15_000 })
    .toEqual([{ threadId: "t-flaky", requestId: "r-dbl-a", decision: "allow", scope: "once" }]);
  // Nothing else went, and the card the second click fell on still waits.
  const key = (await next.getAttribute("data-key")) ?? "";
  await settled(page);
  await expect(next).toHaveAttribute("data-key", key);
  expect(await sent(page)).toHaveLength(1);
});

test("an arrival only raises the count; a card answered elsewhere stays in front until dismissed", async ({
  page,
}) => {
  await open(page);
  await approve(page, "r-front", { command: "echo front" });
  const card = await toCard(page, "r-front");
  const position = page.getByTestId("companion-dock-position");
  // One card shows no stepper.
  const count = async () =>
    (await position.count()) === 0
      ? 1
      : Number(/of (\d+)/.exec((await position.textContent()) ?? "")?.[1]);
  const before = await count();

  await approve(page, "r-later", { command: "echo later" });
  await expect.poll(count).toBe(before + 1);
  await expect(card).toHaveAttribute("data-key", /r-front/);
  await expect(page.getByTestId("companion-dock").getByRole("status")).toHaveText(
    `${before + 1} approvals waiting`,
  );

  await page.evaluate(
    () =>
      void window.gramMock!.respond("t-flaky" as never, "r-front" as never, {
        kind: "approval",
        decision: "deny",
        scope: "once",
      }),
  );
  await expect(card.getByTestId("companion-dock-gone")).toHaveText(
    "No longer waiting: it was answered or withdrawn elsewhere.",
  );
  await expect(card).toHaveAttribute("data-key", /r-front/);
  await expect(card.getByTestId("companion-dock-allow")).toHaveCount(0);
  await expect(card.getByTestId("companion-dock-deny")).toHaveCount(0);
  // Another arrival raises the count; the stale card still holds the front.
  await approve(page, "r-third", { command: "echo third" });
  await expect(page.getByTestId("companion-dock").getByRole("status")).toHaveText(
    `${before + 1} approvals waiting`,
  );
  await expect(card).toHaveAttribute("data-key", /r-front/);

  await card.getByTestId("companion-dock-dismiss").click();
  await expect(page.getByTestId("companion-dock-card")).not.toHaveAttribute("data-key", /r-front/);
});

test("a group that grows while in front goes stale, and its newcomer is never allowed with it", async ({
  page,
}) => {
  await open(page);
  // Equal requests from one feature's worker fold into one ask: "Allow 2 once".
  const worker = await page.evaluate(async () => {
    const mock = window.gramMock!;
    const [home] = await mock.listProjects();
    const space = await mock.saveWorkspace({
      name: "Lint layer",
      projectIds: [home!.id],
      homeProjectId: home!.id,
    });
    await mock.openOrchestrator({ workspaceId: space.workspace.id });
    return (await mock.simulateBrief(space.workspace.id, "lint-sweep", "Lint sweep")).id;
  });
  const same = { command: "bun run lint" };
  // Both arrive in one task, so the dock never holds a one-request version of their group.
  await page.evaluate(
    ([thread, given]) => {
      for (const id of ["r-g1", "r-g2"]) {
        void window.gramMock!.simulateRequest(thread, {
          kind: "approval",
          id,
          toolName: "Bash",
          displayName: "Bash",
          input: given,
          suggestions: [],
        } as never);
      }
    },
    [worker, same] as const,
  );
  const card = await toCard(page, "r-g1");
  await expect(card).toHaveAttribute("data-key", "ask:r-g1,r-g2");
  await expect(card.getByTestId("companion-dock-allow")).toHaveText("Allow 2 once");
  await expect(card.getByTestId("companion-dock-title")).toContainText("× 2");

  await approve(page, "r-g3", same, {}, worker);
  await expect(card.getByTestId("companion-dock-gone")).toContainText("changed while it waited");
  await expect(card.getByTestId("companion-dock-allow")).toHaveCount(0);
  await card.getByTestId("companion-dock-dismiss").click();
  const grown = await toCard(page, "r-g3");
  await expect(grown).toHaveAttribute("data-key", "ask:r-g1,r-g2,r-g3");
  await expect(grown.getByTestId("companion-dock-allow")).toHaveText("Allow 3 once");
  expect(await sent(page)).toEqual([]);
});

test("a send that fails comes back with why and Retry, and Retry sends it once", async ({
  page,
}) => {
  await open(page);
  await approve(page, "r-fail", { command: "gh pr ready 412" });
  const input = page.locator("#companion-input");
  await input.fill(DRAFT);
  await page.evaluate(() => {
    (window as unknown as { failNext: number }).failNext = 1;
  });
  const card = await toCard(page, "r-fail");
  await settled(page);
  await card.getByTestId("companion-dock-allow").click();

  // It comes back without taking the place of the card now in front; its receipt says so and
  // brings it forward.
  const receipt = page.getByTestId("companion-receipt").last();
  await expect(receipt).toHaveAttribute("data-state", "failed", { timeout: 15_000 });
  await receipt.getByRole("button", { name: "Show" }).click();
  const back = page.getByTestId("companion-dock-card");
  await expect(back).toHaveAttribute("data-key", /r-fail/);
  await expect(back.getByRole("alert")).toContainText("Allow once didn't reach Gram.");
  await expect(input).toHaveValue(DRAFT);
  expect(await sent(page)).toEqual([]);

  await settled(page);
  await back.getByTestId("companion-dock-retry").click();
  await expect
    .poll(() => sent(page), { timeout: 15_000 })
    .toEqual([{ threadId: "t-flaky", requestId: "r-fail", decision: "allow", scope: "once" }]);
  // The first receipt still says it failed; the retry has a receipt of its own that says sent.
  const receipts = page.getByTestId("companion-receipt");
  await expect(receipts.last()).toHaveAttribute("data-state", "sent", { timeout: 15_000 });
  await expect(receipts.nth(-2)).toHaveAttribute("data-state", "failed");
  await expect(receipts.nth(-2)).toContainText("Not sent: Allowed once");
});

test("a held answer is taken back from its receipt: the card returns and nothing is sent", async ({
  page,
}) => {
  await open(page);
  await approve(page, "r-undo", { command: "gh release create v2" });
  const card = await toCard(page, "r-undo");
  await settled(page);
  await card.getByTestId("companion-dock-allow").click();
  const receipt = page.getByTestId("companion-receipt").last();
  await expect(receipt).toHaveAttribute("data-state", "held");
  await receipt.getByTestId("companion-receipt-undo").click();
  await expect(receipt).toHaveAttribute("data-state", "undone");
  await expect(receipt).toContainText("Taken back: Allowed once");
  const taken = page.getByTestId("companion-receipt").filter({ hasText: "Taken back" });
  const back = await toCard(page, "r-undo");
  await settled(page);
  await back.getByTestId("companion-dock-deny").click();
  // Only the Deny ever goes: the Allow that was taken back never does.
  await expect
    .poll(() => sent(page), { timeout: 15_000 })
    .toEqual([{ threadId: "t-flaky", requestId: "r-undo", decision: "deny", scope: "once" }]);
  await expect(taken).toHaveCount(1);
  await expect(taken).toHaveAttribute("data-state", "undone");
});

test("a request put up again under its id while Always is confirming goes stale; its new version needs its own confirm", async ({
  page,
}) => {
  await open(page);
  await approve(page, "r-re", { command: "git push -u origin fix/a" }, { ...RULE, shown: "s-1" });
  const card = await toCard(page, "r-re");
  await settled(page);
  const always = card.getByTestId("companion-dock-always");
  await always.click();
  await expect(card.getByTestId("companion-dock-rule")).toBeVisible();
  await expect(always).not.toHaveAttribute("aria-disabled", "true");
  const confirm = (await always.boundingBox())!;

  // The agent puts the same request id up again, saying something else.
  await approve(
    page,
    "r-re",
    { command: "git push --force origin main" },
    { ...RULE, shown: "s-2" },
  );
  await expect(card.getByTestId("companion-dock-gone")).toContainText("changed while it waited");
  await expect(card.getByTestId("companion-dock-rule")).toHaveCount(0);
  await expect(card.getByTestId("companion-dock-always")).toHaveCount(0);
  await expect(card.getByTestId("companion-dock-title")).toHaveText(
    "Sends commits to the shared repository.",
  );
  // A click already on its way to the confirm answers nothing.
  await page.mouse.click(confirm.x + confirm.width / 2, confirm.y + confirm.height / 2);
  await expect(card.getByTestId("companion-dock-gone")).toBeVisible();
  expect(await sent(page)).toEqual([]);

  await settled(page);
  await card.getByTestId("companion-dock-dismiss").click();
  const fresh = await toCard(page, "r-re");
  await expect(fresh.getByTestId("companion-dock-title")).toHaveText(
    "Can overwrite or delete commits in the shared repository.",
  );
  const again = fresh.getByTestId("companion-dock-always");
  await expect(again).toHaveText("Always allow this rule…");
  await settled(page);
  await again.click();
  await expect(fresh.getByTestId("companion-dock-rule")).toContainText("Bash(git push:*)");
  await expect(again).not.toHaveAttribute("aria-disabled", "true");
  await again.click();
  await expect
    .poll(() => sent(page))
    .toEqual([{ threadId: "t-flaky", requestId: "r-re", decision: "allow", scope: "always" }]);
  expect(await shownSent(page)).toEqual(["s-2"]);
});

test("Always shows the rule first and saves on a second press; a must-read approval only opens Gram", async ({
  page,
}) => {
  await open(page);
  await approve(page, "r-rule", { command: "git push -u origin fix/login-redirect" }, RULE);
  await approve(
    page,
    "r-withheld",
    { command: "rm -rf build" },
    { allowWithheld: "The exact command didn't arrive." },
  );
  const card = await toCard(page, "r-rule");
  await settled(page);
  const always = card.getByTestId("companion-dock-always");
  await expect(always).toHaveText("Always allow this rule…");
  await always.click();
  await expect(card.getByTestId("companion-dock-rule")).toContainText("Bash(git push:*)");
  await expect(always).toHaveText("Always allow this rule");
  await expect(card.getByTestId("companion-dock-allow")).toHaveCount(0);
  await expect(card.getByTestId("companion-dock-always-back")).toBeVisible();
  // The confirm takes no click until it has settled.
  await expect(always).toHaveAttribute("aria-disabled", "true");
  expect(await sent(page)).toEqual([]);
  await card.getByTestId("companion-dock-always-back").click();
  await expect(card.getByTestId("companion-dock-allow")).toBeVisible();
  await always.click();
  await expect(always).not.toHaveAttribute("aria-disabled", "true");
  await always.click();
  await expect
    .poll(() => sent(page))
    .toEqual([{ threadId: "t-flaky", requestId: "r-rule", decision: "allow", scope: "always" }]);
  await expect(page.getByTestId("companion-receipt").last()).toContainText("Always allowed");

  const withheld = await toCard(page, "r-withheld");
  await expect(withheld.getByTestId("companion-dock-verbs").getByRole("button")).toHaveText([
    "Open in Gram",
  ]);
});

test("a long command stays behind its press and opens in place; keys reach the dock and Escape leaves it", async ({
  page,
}) => {
  await open(page);
  const lines = Array.from({ length: 12 }, (_, index) => `echo step ${index + 1}`).join("\n");
  await approve(page, "r-long", { command: lines, description: "Run the twelve steps" });
  await approve(page, "r-long-next", { command: "echo next" });
  const input = page.locator("#companion-input");
  await input.fill(DRAFT);
  const card = await toCard(page, "r-long");
  await expect(card.getByTestId("companion-dock-title")).toHaveText("Prints text.");
  await expect(card).toContainText("The agent says: “Run the twelve steps”");
  const more = card.getByTestId("ask-details");
  await expect(more).toHaveText("Show the full command");
  await more.click();
  await expect(card.getByTestId("approval-subject")).toHaveText(lines);
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(1280);

  // Number keys type; they never answer.
  await input.focus();
  await input.press("End");
  await page.keyboard.type(" 1 2 3");
  await expect(input).toHaveValue(`${DRAFT} 1 2 3`);
  await input.fill(DRAFT);
  await input.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(3, 3));

  // Shift+Tab from the composer reaches the dock's last verb, Escape gives the caret back.
  await page.keyboard.press("Shift+Tab");
  await expect(card.getByTestId("companion-dock-deny")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  await expect(page.getByTestId("companion-bubble")).toBeVisible();
  expect(await input.evaluate((field: HTMLTextAreaElement) => field.selectionStart)).toBe(3);
  expect(await sent(page)).toEqual([]);

  // Enter on a focused verb answers; focus moves to the next card's question.
  await page.keyboard.press("Shift+Tab");
  await settled(page);
  await page.keyboard.press("Enter");
  await expect
    .poll(() => sent(page), { timeout: 15_000 })
    .toEqual([{ threadId: "t-flaky", requestId: "r-long", decision: "deny", scope: "once" }]);
  await expect(page.getByTestId("companion-dock-title")).toBeFocused();
  await expect(input).toHaveValue(DRAFT);
});

test("the draft outlives collapsing the chat and a question's sheet", async ({ page }) => {
  await open(page);
  const input = page.locator("#companion-input");
  await input.fill(DRAFT);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("companion-bubble")).toHaveCount(0);
  await page.getByTestId("companion-avatar").click();
  await expect(input).toHaveValue(DRAFT);

  const ask = page.getByTestId("companion-ask").first();
  await ask.click();
  await expect(page.getByTestId("companion-decide")).toBeVisible();
  await page.getByRole("button", { name: "Back to the chat" }).click();
  await expect(input).toHaveValue(DRAFT);
});

test("a double click that lands on the next card's Open in Gram does nothing", async ({ page }) => {
  await open(page);
  await approve(page, "r-g-a", { command: "echo first" });
  await approve(
    page,
    "r-g-w",
    { command: "rm -rf build" },
    { allowWithheld: "The exact command didn't arrive." },
  );
  const card = await toCard(page, "r-g-a");
  await settled(page);
  const allow = (await card.getByTestId("companion-dock-allow").boundingBox())!;
  await page.mouse.dblclick(allow.x + allow.width / 2, allow.y + allow.height / 2);

  const next = page.getByTestId("companion-dock-card");
  await expect(next).toHaveAttribute("data-key", /r-g-w/);
  await expect(page.getByTestId("companion-bubble")).toBeVisible();
  await expect(next.getByTestId("companion-dock-open")).toBeVisible();
  await expect
    .poll(() => sent(page), { timeout: 15_000 })
    .toEqual([{ threadId: "t-flaky", requestId: "r-g-a", decision: "allow", scope: "once" }]);
  await expect(page.getByTestId("companion-bubble")).toBeVisible();
});

test("the stepper keeps focus: Enter on an arrow lands in the next card, a mouse step leaves the composer focused", async ({
  page,
}) => {
  await open(page);
  await approve(page, "r-step-a", { command: "echo a" });
  await approve(page, "r-step-b", { command: "echo b" });
  // The later of the two always has a card before it, whatever else waits.
  const card = await toCard(page, "r-step-b");
  const input = page.locator("#companion-input");
  const inDock = () =>
    page.evaluate(() => document.activeElement?.closest("[data-testid=companion-dock]") !== null);

  // Enter on an arrow steps; focus stays on the stepper of the card that came into place, so the
  // arrow keys go on stepping.
  await card.getByRole("button", { name: "Previous approval" }).focus();
  await page.keyboard.press("Enter");
  await expect(card).not.toHaveAttribute("data-key", /r-step-b/);
  await expect.poll(inDock).toBe(true);
  await page.keyboard.press("ArrowRight");
  await expect(card).toHaveAttribute("data-key", /r-step-b/);
  await expect.poll(inDock).toBe(true);

  await input.fill(DRAFT);
  await input.focus();
  await card.getByRole("button", { name: "Previous approval" }).click();
  await expect(card).not.toHaveAttribute("data-key", /r-step-b/);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(DRAFT);
  expect(await sent(page)).toEqual([]);
});

test("a send refused after its request was put up again offers no Retry: only a fresh answer to what it says now", async ({
  page,
}) => {
  await open(page);
  await approve(page, "r-hold", { command: "rm -rf build" }, { shown: "s-1" });
  const card = await toCard(page, "r-hold");
  await settled(page);
  await failNext(page);
  await card.getByTestId("companion-dock-allow").click();
  // While the answer is held, the agent puts the same id up again, saying something else.
  await approve(page, "r-hold", { command: "git push --force origin main" }, { shown: "s-2" });
  const receipt = page.getByTestId("companion-receipt").filter({ hasText: "Deletes build." });
  await expect(receipt).toHaveAttribute("data-state", "failed", { timeout: 15_000 });

  const fresh = await toCard(page, "r-hold");
  await expect(fresh.getByTestId("companion-dock-title")).toHaveText(
    "Can overwrite or delete commits in the shared repository.",
  );
  await expect(fresh.getByTestId("companion-dock-retry")).toHaveCount(0);
  await expect(fresh.getByTestId("companion-dock-problem")).toContainText("has changed since");
  expect(await sent(page)).toEqual([]);
  await settled(page);
  await fresh.getByTestId("companion-dock-allow").click();
  await expect
    .poll(() => sent(page), { timeout: 15_000 })
    .toEqual([{ threadId: "t-flaky", requestId: "r-hold", decision: "allow", scope: "once" }]);
  // The answer named the version on screen, so the server takes it for that one only.
  expect(await shownSent(page)).toEqual(["s-2"]);
});

test("part of a group that failed, and the group it then joins, get no Retry: each needs a fresh answer", async ({
  page,
}) => {
  await open(page);
  const thread = await workerOf(page, "retry-sweep");
  const same = { command: "bun run lint --fix" };
  await together(page, thread, ["r-h1", "r-h2"], same);
  const card = await toCard(page, "r-h1");
  await expect(card).toHaveAttribute("data-key", "ask:r-h1,r-h2");
  await settled(page);
  await failNext(page);
  await card.getByTestId("companion-dock-allow").click();

  const receipt = page.getByTestId("companion-receipt").filter({ hasText: "Runs bun run lint." });
  await expect(receipt).toHaveAttribute("data-state", "failed", { timeout: 15_000 });
  await expect(receipt).toContainText("1 of 2 not sent");
  const left = await toCard(page, "r-h1");
  await expect(left).toHaveAttribute("data-key", "ask:r-h1");
  await expect(left.getByTestId("companion-dock-retry")).toHaveCount(0);
  await expect(left.getByTestId("companion-dock-problem")).toContainText("has changed since");
  expect((await sent(page)).map((each) => each.requestId)).toEqual(["r-h2"]);

  // An equal request joins it: still no Retry, and the old card goes stale.
  await approve(page, "r-h3", same, {}, thread);
  await expect(left.getByTestId("companion-dock-gone")).toContainText("changed while it waited");
  await settled(page);
  await left.getByTestId("companion-dock-dismiss").click();
  const grown = await toCard(page, "r-h3");
  await expect(grown).toHaveAttribute("data-key", "ask:r-h1,r-h3");
  await expect(grown.getByTestId("companion-dock-retry")).toHaveCount(0);
  await expect(grown.getByTestId("companion-dock-allow")).toHaveText("Allow 2 once");
  expect((await sent(page)).map((each) => each.requestId)).toEqual(["r-h2"]);
  await settled(page);
  await grown.getByTestId("companion-dock-allow").click();
  await expect
    .poll(async () => (await sent(page)).map((each) => each.requestId).toSorted(), {
      timeout: 15_000,
    })
    .toEqual(["r-h1", "r-h2", "r-h3"]);
});

test("a held Enter never confirms Always: it takes a fresh press", async ({ page }) => {
  await open(page);
  await approve(page, "r-key", { command: "git push -u origin fix/key" }, RULE);
  const card = await toCard(page, "r-key");
  await settled(page);
  const always = card.getByTestId("companion-dock-always");
  await always.focus();
  await page.keyboard.down("Enter");
  // The first press shows the rule and moves focus onto it, off the button.
  await expect(card.getByTestId("companion-dock-rule")).toBeFocused();
  await expect(always).toHaveText("Always allow this rule");
  await expect(always).not.toHaveAttribute("aria-disabled", "true");
  // Enter still held, repeating: on the rule, and on the confirm if focus goes back to it.
  await page.keyboard.down("Enter");
  await always.focus();
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await expect(card.getByTestId("companion-dock-rule")).toBeVisible();
  expect(await sent(page)).toEqual([]);
  await page.keyboard.up("Enter");

  await page.keyboard.press("Enter");
  await expect
    .poll(() => sent(page))
    .toEqual([{ threadId: "t-flaky", requestId: "r-key", decision: "allow", scope: "always" }]);
});

test("a held Enter that answers the last card never sends the draft it lands in", async ({
  page,
}) => {
  await open(page);
  const input = page.locator("#companion-input");
  await input.fill(DRAFT);
  await approve(page, "r-last", { command: "bun run build" });
  const card = await toCard(page, "r-last");
  await expect(page.getByTestId("companion-dock-position")).toHaveCount(0);
  await settled(page);
  await card.getByTestId("companion-dock-allow").focus();
  // The first keydown answers and moves focus to the composer; the repeats land there.
  await page.keyboard.down("Enter");
  await expect(input).toBeFocused();
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(page.getByTestId("companion-dock")).toHaveCount(0);
  await expect(input).toHaveValue(DRAFT);
  expect(await said(page)).toEqual([]);
  await expect
    .poll(() => sent(page), { timeout: 15_000 })
    .toEqual([{ threadId: "t-flaky", requestId: "r-last", decision: "allow", scope: "once" }]);
  expect(await said(page)).toEqual([]);

  // A fresh Enter in the composer still sends it.
  await page.keyboard.press("Enter");
  await expect.poll(() => said(page)).toEqual([DRAFT]);
});

test("a held Enter that confirms Always on the last card never sends the draft either", async ({
  page,
}) => {
  await open(page);
  const input = page.locator("#companion-input");
  await input.fill(DRAFT);
  await approve(page, "r-last-always", { command: "git push -u origin fix/last" }, RULE);
  const card = await toCard(page, "r-last-always");
  await expect(page.getByTestId("companion-dock-position")).toHaveCount(0);
  await settled(page);
  const always = card.getByTestId("companion-dock-always");
  await always.click();
  await expect(card.getByTestId("companion-dock-rule")).toBeVisible();
  await expect(always).not.toHaveAttribute("aria-disabled", "true");
  await always.focus();
  await page.keyboard.down("Enter");
  await expect(input).toBeFocused();
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect
    .poll(() => sent(page))
    .toEqual([
      { threadId: "t-flaky", requestId: "r-last-always", decision: "allow", scope: "always" },
    ]);
  await expect(input).toHaveValue(DRAFT);
  expect(await said(page)).toEqual([]);
});

const shrinkDock = async (page: Page) => {
  const bubble = page.getByTestId("companion-bubble");
  const handle = bubble.getByTestId("companion-resize");
  await handle.hover();
  const grip = (await handle.boundingBox())!;
  const box = (await bubble.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(grip.x + 100, grip.y - box.height + 185, { steps: 8 });
  await page.mouse.up();
  await expect(bubble).toHaveCSS("width", "280px");
  await expect(bubble).toHaveCSS("height", "200px");
};

const biggerText = (page: Page) =>
  page.evaluate(() => document.documentElement.style.setProperty("font-size", "20px", "important"));

const requestBounds = (page: Page) =>
  page.locator(".companion-request-body").evaluate((body) => ({
    visible: body.clientHeight,
    content: body.scrollHeight,
    horizontalOverflow: body.scrollWidth - body.clientWidth,
  }));

for (const method of ["pointer", "keyboard"] as const) {
  test(`approval visibility: ${method} confirmation cannot save an obscured rule after resize`, async ({
    page,
  }) => {
    await open(page);
    await biggerText(page);
    await approve(page, "r-visibility", { command: "git push" }, RULE);
    const card = await toCard(page, "r-visibility");
    const input = page.locator("#companion-input");
    await input.fill(DRAFT);
    await input.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(2, 5));
    const always = card.getByTestId("companion-dock-always");
    await expect(always).toBeEnabled();
    if (method === "pointer") await always.click();
    else await always.press("Enter");
    const rule = card.getByTestId("companion-dock-rule");
    await expect(method === "pointer" ? input : rule).toBeFocused();
    await expect(rule).toContainText("Bash(git push:*)");
    await expect(rule).toContainText("Applies to");
    await expect(card.getByTestId("companion-dock-title")).toHaveText(
      "Sends commits to the shared repository.",
    );
    await expect(always).toHaveAttribute("aria-disabled", "true");
    await expect(always).toBeEnabled();
    await expect(rule).toBeInViewport({ ratio: 0.99 });
    await expect(card.getByTestId("companion-dock-title")).toBeInViewport({ ratio: 0.99 });
    const normal = await requestBounds(page);
    expect(normal.visible).toBeGreaterThanOrEqual(normal.content);
    expect(normal.horizontalOverflow).toBe(0);
    await expect(input).toBeInViewport({ ratio: 0.99 });
    await shrinkDock(page);
    const compact = await requestBounds(page);
    expect(compact.visible).toBeLessThan(compact.content);
    await expect(input).toBeInViewport({ ratio: 0.99 });
    const body = card.locator(".companion-request-body");
    await body.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(rule).not.toBeInViewport({ ratio: 0.99 });
    if (await always.isVisible()) {
      if (method === "pointer") await always.click();
      else await always.press("Enter");
    }
    expect(await sent(page)).toEqual([]);
    await expect(always).toBeHidden();
    await expect(card.getByTestId("companion-dock-open")).toBeInViewport();
    await body.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(always).toBeHidden();
    await always.dispatchEvent("click");
    expect(await sent(page)).toEqual([]);
    await expect(input).toHaveValue(DRAFT);
    await page.getByTestId("companion-bubble").getByTestId("companion-resize").dblclick();
    await expect(always).toBeEnabled();
    await expect(rule).toBeInViewport({ ratio: 0.99 });
    await expect(card.getByTestId("companion-dock-title")).toBeInViewport({ ratio: 0.99 });
    const restored = await requestBounds(page);
    expect(restored.visible).toBeGreaterThanOrEqual(restored.content);
    await card.getByTestId("companion-dock-always-back").click();
    await expect(rule).toHaveCount(0);
    expect(await sent(page)).toEqual([]);
    expect(
      await input.evaluate((field: HTMLTextAreaElement) => [
        field.selectionStart,
        field.selectionEnd,
      ]),
    ).toEqual([2, 5]);
    if (method === "pointer") await always.click();
    else await always.press("Enter");
    await expect(rule).toBeInViewport({ ratio: 0.99 });
    await expect(always).toBeEnabled();
    expect(await sent(page)).toEqual([]);
    if (method === "pointer") await always.click();
    else await always.press("Enter");
    await expect
      .poll(() => sent(page))
      .toEqual([
        { threadId: "t-flaky", requestId: "r-visibility", decision: "allow", scope: "always" },
      ]);
    await expect(rule).toHaveCount(0);
    await expect(input).toHaveValue(DRAFT);
    expect(
      await input.evaluate((field: HTMLTextAreaElement) => [
        field.selectionStart,
        field.selectionEnd,
      ]),
    ).toEqual([2, 5]);
  });
}

test("approval visibility: a long command opens beside its answers, and a clipped card requires full review", async ({
  page,
}) => {
  await open(page);
  await biggerText(page);
  const command = Array.from({ length: 24 }, (_, i) => `echo step ${i + 1}`).join("\n");
  await approve(page, "r-long-visible", { command }, RULE);
  const card = await toCard(page, "r-long-visible");
  const input = page.locator("#companion-input");
  await input.fill(DRAFT);
  await settled(page);
  const allow = card.getByTestId("companion-dock-allow");
  const all = card.getByTestId("companion-dock-always");
  const full = card.getByTestId("companion-dock-open");
  await expect(allow).toBeInViewport();
  await expect(full).toHaveCount(0);
  await expect(input).toBeInViewport({ ratio: 0.99 });
  await card.getByTestId("ask-details").click();
  await expect(card.getByTestId("approval-subject")).toHaveText(command);
  await expect(allow).toBeInViewport({ ratio: 0.99 });
  await expect(all).toBeInViewport({ ratio: 0.99 });
  await expect(input).toBeInViewport({ ratio: 0.99 });
  await expect(card.getByTestId("companion-dock-title")).toBeInViewport({ ratio: 0.99 });
  await shrinkDock(page);
  const body = card.locator(".companion-request-body");
  await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(card.getByTestId("companion-dock-title")).not.toBeInViewport();
  await expect(full).toBeInViewport();
  await expect(allow).toBeHidden();
  await expect(all).toBeHidden();
  await allow.dispatchEvent("click");
  await all.dispatchEvent("click");
  await expect(card.getByTestId("companion-dock-rule")).toHaveCount(0);
  await expect(page.getByTestId("companion-receipt")).toHaveCount(0);
  await expect(input).toHaveValue(DRAFT);
  await full.press("Enter");
  await expect(page.getByTestId("companion-bubble")).toHaveCount(0);
  expect(await sent(page)).toEqual([]);
});

test("approval visibility: a failed approval cannot retry a clipped command", async ({ page }) => {
  await open(page);
  await approve(page, "r-clipped-retry", { command: "echo one\necho two\necho three" });
  const card = await toCard(page, "r-clipped-retry");
  const input = page.locator("#companion-input");
  await input.fill(DRAFT);
  await settled(page);
  await failNext(page);
  await card.getByTestId("companion-dock-allow").click();
  const receipt = page.getByTestId("companion-receipt").last();
  await expect(receipt).toHaveAttribute("data-state", "failed", { timeout: 15_000 });
  await receipt.getByRole("button", { name: "Show" }).click();
  const retry = card.getByTestId("companion-dock-retry");
  await expect(retry).toBeEnabled();
  await shrinkDock(page);
  await biggerText(page);
  await expect(card.getByTestId("companion-dock-open")).toBeInViewport();
  await expect(retry).toBeHidden();
  await retry.dispatchEvent("click");
  await expect(card.getByRole("alert")).toContainText("didn't reach Gram");
  await expect(input).toHaveValue(DRAFT);
  expect(await sent(page)).toEqual([]);
});
