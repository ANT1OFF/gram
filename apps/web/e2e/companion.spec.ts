import { expect, test, type Locator, type Page } from "@playwright/test";

// Companion mode: the whole window becomes one avatar and its bubble, a message from the bubble
// reaches the thread itself, and the same keys bring the full app back with the message in it.

test("the shortcut floats the avatar over the app, the bubble sends to the thread, and back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();

  await page.keyboard.press("ControlOrMeta+Alt+6");
  const layer = page.getByTestId("companion");
  await expect(layer).toHaveAttribute("data-companion-overlay", "true");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await expect(page.getByTestId("companion-bubble")).toHaveCount(0);

  await page.getByTestId("companion-avatar").click();
  const bubble = page.getByTestId("companion-bubble");
  await expect(bubble).toBeVisible();
  await bubble.getByLabel("Message the orchestrator").fill("Companion says hello");
  await bubble.getByLabel("Message the orchestrator").press("Enter");
  await expect(bubble.getByLabel("Message the orchestrator")).toHaveValue("");
  await expect(
    page.getByTestId("app-shell").getByText("Companion says hello").first(),
  ).toBeVisible();

  await page.keyboard.press("ControlOrMeta+Alt+6");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await expect(page.getByTestId("companion")).toHaveCount(0);
  await expect(page.getByText("Companion says hello").first()).toBeVisible();

  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.reload();
  await expect(page.getByTestId("companion-avatar")).toBeVisible();
  await expect(page.getByTestId("app-shell")).toBeVisible();
});

test("dedicated mode swaps the app for the avatar, and is kept", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByTestId("companion-avatar").click({ button: "right" });
  await page.getByTestId("companion-dedicated").click();
  await expect(page.getByTestId("app-shell")).toHaveCount(0);
  await expect(page.getByTestId("companion")).not.toHaveAttribute("data-companion-overlay", "true");

  await page.reload();
  await expect(page.getByTestId("companion-avatar")).toBeVisible();
  await expect(page.getByTestId("app-shell")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await expect(page.getByTestId("companion")).toHaveCount(0);
});

test("the icon drags to an edge without opening, stays there after a reload, and hovers a hint", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  const icon = page.getByTestId("companion-avatar");
  await expect(icon).toBeVisible();
  await expect(page.getByTestId("companion-hint")).toHaveCount(0);

  await icon.hover();
  await expect(page.getByTestId("companion-hint")).toBeVisible();

  const box = (await icon.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(400, 500, { steps: 8 });
  await page.mouse.move(30, 560, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId("companion-bubble")).toHaveCount(0);
  await expect(page.getByTestId("companion-anchor")).toHaveAttribute("data-edge", "left");

  await page.reload();
  await expect(page.getByTestId("companion-anchor")).toHaveAttribute("data-edge", "left");
  await expect.poll(async () => (await icon.boundingBox())?.x).toBe(16);

  await icon.click();
  await expect(page.getByTestId("companion-bubble")).toBeVisible();
});

test("a dragged icon is under the pointer in the frame of each move, not a frame behind", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  const icon = page.getByTestId("companion-avatar");
  await expect(icon).toBeVisible();

  // Each frame of the drag: how far the icon is from where the latest move puts it. The browser
  // runs a move just before the frame's callbacks, so a position set by a later render is a frame
  // behind.
  await page.evaluate(() => {
    const anchor = document.querySelector('[data-testid="companion-anchor"]')!;
    const seen = {
      offset: { x: 0, y: 0 },
      pointer: undefined as { x: number; y: number } | undefined,
      misses: [] as number[],
      frames: 0,
      down: false,
    };
    Object.assign(window, { dragFrames: seen });
    window.addEventListener(
      "pointerdown",
      (event) => {
        const box = anchor.getBoundingClientRect();
        seen.offset = { x: event.clientX - box.left, y: event.clientY - box.top };
        seen.down = true;
      },
      true,
    );
    window.addEventListener(
      "pointermove",
      (event) => {
        if (seen.down) seen.pointer = { x: event.clientX, y: event.clientY };
      },
      true,
    );
    window.addEventListener("pointerup", () => (seen.down = false), true);
    const frame = () => {
      if (seen.down && seen.pointer !== undefined && anchor.matches("[data-dragging]")) {
        const box = anchor.getBoundingClientRect();
        const off = Math.hypot(
          box.left - (seen.pointer.x - seen.offset.x),
          box.top - (seen.pointer.y - seen.offset.y),
        );
        seen.frames += 1;
        if (off > 0.5) seen.misses.push(Math.round(off));
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });

  const box = (await icon.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  for (let step = 1; step <= 40; step++)
    await page.mouse.move(box.x + 20 - step * 15, box.y + 20 + step * 10);
  const seen = await page.evaluate(
    () => (window as unknown as { dragFrames: { frames: number; misses: number[] } }).dragFrames,
  );
  await page.mouse.up();
  expect(seen.frames).toBeGreaterThan(20);
  expect(seen.misses).toEqual([]);
});

test("setup links a new orchestrator, turns the companion on and keeps the link", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("app-shell")).toBeVisible();

  await page.getByRole("button", { name: /^More/ }).first().click();
  await page.getByTestId("menu-view").click();
  await page.getByTestId("menu-companion").click();
  await expect(page.getByTestId("companion-setup")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("companion-setup")).toHaveCount(0);

  await page.getByTestId("companion-enter").click();
  const setup = page.getByTestId("companion-setup");
  await expect(setup).toBeVisible();
  await setup.getByTestId("companion-setup-new").click();
  await setup.getByTestId("companion-setup-name").fill("Companion e2e");
  await setup.getByTestId("companion-setup-on").click();

  await expect(page.getByTestId("companion")).toHaveAttribute("data-companion-overlay", "true");
  await page.getByTestId("companion-avatar").click();
  await expect(page.getByLabel("Message the orchestrator")).toBeVisible();

  const linked = await page.evaluate(
    () =>
      (
        JSON.parse(localStorage.getItem("gram.companion") ?? "{}") as {
          state?: { workspaceId?: string };
        }
      ).state?.workspaceId,
  );
  expect(linked).toBeTruthy();
  await page.reload();
  await page.getByTestId("companion-avatar").click();
  await expect(page.getByLabel("Message the orchestrator")).toBeVisible();
});

test("files attach from the + button and from a drop on the icon, as chips, and send", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");

  const avatar = page.getByTestId("companion-avatar");
  const dropped = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["dropped"], "dropped.txt", { type: "text/plain" }));
    return transfer;
  });
  await avatar.dispatchEvent("dragenter", { dataTransfer: dropped });
  await expect(avatar).toHaveAttribute("data-file-over", "true");
  await avatar.dispatchEvent("drop", { dataTransfer: dropped });
  const bubble = page.getByTestId("companion-bubble");
  await expect(bubble).toBeVisible();
  await expect(avatar).not.toHaveAttribute("data-file-over", "true");
  await expect(bubble.getByTestId("attachment-chip")).toHaveCount(1);

  await bubble.getByTestId("companion-file-input").setInputFiles({
    name: "picked.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("picked"),
  });
  const chips = bubble.getByTestId("attachment-chip");
  await expect(chips).toHaveCount(2);
  await expect(chips.nth(1)).toHaveAttribute("data-status", "ready");
  await bubble.getByRole("button", { name: "Send" }).click();
  await expect(chips).toHaveCount(0);
});

test("the chat holds only messages; tasks and the plan open over it from the top line, and a task opens in the sheet", async ({
  page,
}) => {
  await page.addInitScript(() => sessionStorage.setItem("gram.mock.orchestration", "realistic"));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByTestId("companion-avatar").click();
  const bubble = page.getByTestId("companion-bubble");
  await expect(bubble).toBeVisible();
  await expect(bubble.getByTestId("companion-history")).toBeVisible();
  await expect(bubble.getByTestId("companion-task")).toHaveCount(0);
  await expect(bubble.getByTestId("companion-peek")).toHaveCount(0);

  const line = bubble.getByTestId("companion-topline");
  await line.hover();
  const peek = bubble.getByTestId("companion-peek");
  await expect(peek).toBeVisible();
  const history = await bubble.getByTestId("companion-history").boundingBox();
  await expect(peek.getByTestId("companion-task").first()).toBeVisible();
  expect(await bubble.getByTestId("companion-history").boundingBox()).toEqual(history);

  await peek.getByTestId("companion-task").first().click();
  const sheet = page.getByTestId("companion-sheet");
  await expect(sheet).toHaveAttribute("data-kind", "task");
  await expect(sheet.getByTestId("companion-task-sheet")).toBeVisible();
  await expect(page.getByTestId("companion")).toHaveAttribute("data-companion-overlay", "true");

  await sheet.getByRole("button", { name: "Open in Gram" }).click();
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await expect(page.getByTestId("companion")).toHaveCount(0);
  await expect(page).toHaveURL(/\/t\//);
});

test("a shared mock is a compact card that opens beside the chat, and Pick sends the choice", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.evaluate(() =>
    window.gramMock!.simulateMessage(
      "t-flaky" as never,
      {
        id: "m-companion-mock",
        role: "assistant",
        parts: [
          { type: "text", text: "Two directions for the empty state." },
          {
            type: "data-mock",
            id: "companion-mock-1",
            data: {
              title: "Empty state",
              version: 2,
              page: "/tmp/mock/v2.html",
              directions: [
                { name: "Quiet", shots: {} },
                { name: "Guided", shots: {} },
              ],
            },
          },
        ],
      } as never,
    ),
  );
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByTestId("companion-avatar").click();
  const card = page.getByTestId("companion-card").filter({ hasText: "Empty state" });
  await expect(card).toHaveAttribute("data-kind", "mock");
  await card.click();
  const side = page.getByTestId("companion-side");
  await expect(side).toHaveAttribute("data-tab", "mock");
  await expect(page.getByTestId("companion-bubble")).toBeVisible();
  await side.getByRole("button", { name: "Pick this" }).nth(1).click();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await expect(page.getByText('Go with the "Guided" direction').first()).toBeVisible();
});

test("the agent's private screen streams beside the chat, folds to a chip, comes back and stops", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByTestId("companion-avatar").click();
  await expect(page.getByTestId("companion-side")).toHaveCount(0);

  await page.evaluate(() =>
    window.gramMock!.simulateComputerScreen({
      threadId: "t-flaky" as never,
      action: "Clicked at 300, 200",
    }),
  );
  const side = page.getByTestId("companion-side");
  const chip = page.getByTestId("companion-side-chip");
  await expect(chip).toHaveAccessibleName("Watch screen · live");
  await expect(side).toHaveCount(0);
  await expect(page.locator("html")).toHaveAttribute("data-companion-sharing", "");
  await chip.press("Enter");
  await expect(side).toHaveAttribute("data-tab", "screen");
  await expect(side.getByTestId("companion-side-frame")).toHaveAttribute(
    "src",
    /^data:image\/jpeg/,
  );
  await expect(side.getByTestId("companion-side-status")).toContainText("Clicked at 300, 200");
  await expect(page.getByTestId("companion-bubble")).toBeVisible();

  await side.getByRole("button", { name: "Minimise" }).click();
  await expect(side).toHaveCount(0);
  await expect(chip).toHaveAccessibleName("Watch screen · live");
  await chip.click();
  await expect(side).toBeVisible();
  await expect(side.getByTestId("companion-side-frame")).toHaveAttribute(
    "src",
    /^data:image\/jpeg/,
  );

  await side.getByRole("button", { name: "Stop" }).click();
  await expect(side).toHaveCount(0);
  expect(await page.evaluate(() => window.gramMock!.computerScreenStops.count)).toBe(1);
  await page.evaluate(() =>
    window.gramMock!.simulateComputerScreen({ threadId: "t-deps" as never }),
  );
  await expect(chip).toBeVisible();
  await expect(side).toHaveCount(0);
  await page
    .getByTestId("companion-bubble")
    .getByRole("button", { name: "Stop", exact: true })
    .press("Enter");
  await expect(chip).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-companion-sharing");
  expect(await page.evaluate(() => window.gramMock!.computerScreenStops.count)).toBe(2);
});

test("the main window says a private screen is live and can stop it, with the companion closed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  const chip = page.getByTestId("private-screen-chip");
  await expect(chip).toHaveCount(0);
  await page.evaluate(() =>
    window.gramMock!.simulateComputerScreen({ threadId: "t-flaky" as never, action: "Typed" }),
  );
  await expect(chip).toContainText("Private screen live");
  await chip.getByRole("button", { name: "Stop" }).click();
  await expect(chip).toHaveCount(0);
  expect(await page.evaluate(() => window.gramMock!.computerScreenStops.count)).toBe(1);
});

const openTools = async (bubble: Locator) => {
  const more = bubble.getByTestId("companion-more");
  if ((await more.getAttribute("aria-expanded")) !== "true") await more.click();
};

const bashStep = (id: string, state: string) => ({
  type: "dynamic-tool",
  toolName: "Bash",
  toolCallId: id,
  state,
  input: { command: "bun test", description: `Run ${id}` },
  ...(state === "output-available" ? { output: "ok" } : {}),
});

test("Activity opens the agent's steps beside the chat, and they follow the work", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  const send = (parts: unknown[]) =>
    page.evaluate(
      (sent) =>
        window.gramMock!.simulateMessage(
          "t-flaky" as never,
          { id: "m-companion-activity", role: "assistant", parts: sent } as never,
        ),
      parts,
    );
  await send([bashStep("the build", "input-available")]);
  await page.evaluate(() => window.gramMock!.simulateStatus("t-flaky" as never, "running"));
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByTestId("companion-avatar").click();
  const bubble = page.getByTestId("companion-bubble");
  await openTools(bubble);
  // One way to Activity at a time, however it is spelled: the composer's, never a top-row icon
  // nor the folded panel's chip beside it.
  const showActivity = page
    .getByRole("button", { name: /show activity/i })
    .and(page.locator(':not([data-testid="show-activity"])'))
    .filter({ visible: true });
  const activity = page.getByTestId("companion-activity-tool");
  await expect(activity).toHaveAccessibleName("Show activity");
  await expect(activity).not.toHaveAttribute("data-live");
  await expect(showActivity).toHaveCount(1);
  await expect(page.getByTestId("companion-side")).toBeHidden();
  await activity.click();

  const side = page.getByTestId("companion-side");
  await expect(side).toHaveAttribute("data-tab", "activity");
  const steps = side.getByTestId("companion-activity-step");
  await expect(steps.last()).toHaveText(/Run the build/);
  await expect(steps.last()).toHaveAttribute("data-tone", "running");
  await expect(side.getByTestId("companion-side-status")).toContainText("Run the build");

  await send([bashStep("the build", "output-available"), bashStep("the tests", "input-available")]);
  await expect(steps.filter({ hasText: "Run the build" })).toHaveAttribute("data-tone", "done");
  await expect(steps.last()).toHaveText(/Run the tests/);

  // While Activity's tab is shown, nothing else offers it, even with the composer's tools open.
  const chip = page.getByTestId("companion-side-chip");
  await expect(chip).toHaveCount(0);
  await bubble.locator("#companion-input").hover();
  await openTools(bubble);
  await expect(showActivity).toHaveCount(0);

  // Folded Activity returns through More alone.
  await side.getByRole("button", { name: "Minimise" }).click();
  await expect(side).toHaveCount(0);
  await expect(chip).toHaveCount(0);
  await expect(page.getByTestId("companion-activity")).toHaveCount(0);
  const more = bubble.getByTestId("companion-more");
  if ((await more.getAttribute("aria-expanded")) === "true") await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "false");
  const input = bubble.locator("#companion-input");
  await input.fill("Keep my selection");
  await input.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(2, 6));
  await expect(activity).toBeHidden();
  await expect(showActivity).toHaveCount(0);
  await expect(bubble.getByTestId("companion-tools")).toBeHidden();
  const plus = (await more.boundingBox())!;
  await openTools(bubble);
  await expect(activity).toBeVisible();
  await expect(activity).toHaveAccessibleName("Show activity");
  await expect(activity).not.toHaveAttribute("data-mark");
  await expect(activity).toHaveText("Activity");
  await expect(
    bubble.getByTestId("companion-tools").getByRole("button", { name: "Show activity" }),
  ).toBeVisible();
  const folded = (await activity.boundingBox())!;
  expect(folded.y + folded.height).toBeLessThanOrEqual(plus.y);
  expect(folded.x).toBeGreaterThanOrEqual(plus.x);
  await expect(showActivity).toHaveCount(1);
  await activity.press("Escape");
  await expect(input).toBeFocused();
  await expect(activity).toBeHidden();
  await openTools(bubble);
  await activity.click();
  await expect(side.getByRole("tab", { name: "Activity" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(side).toHaveCount(0);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Keep my selection");
  expect(
    await input.evaluate((field: HTMLTextAreaElement) => [
      field.selectionStart,
      field.selectionEnd,
    ]),
  ).toEqual([2, 6]);

  // Fresh steps do not add a second route or a mark to the composer.
  await page.evaluate(() =>
    window.gramMock!.simulatePlan(
      "t-flaky" as never,
      {
        goal: "Make the retry test deterministic",
        basis: "spec",
        updatedBy: "agent",
        updatedAt: Date.now(),
        steps: [
          { id: "s1", text: "Switch to the fake clock", status: "done", source: "agent" },
          { id: "s2", text: "Run it twenty times", status: "doing", source: "agent" },
        ],
      } as never,
    ),
  );
  await expect(activity).toBeHidden();
  await expect(more).not.toHaveAttribute("data-mark");
  await openTools(bubble);
  await expect(activity).not.toHaveAttribute("data-mark");
  await expect(chip).toHaveCount(0);
  await expect(page.getByTestId("companion-activity")).toHaveCount(0);
  await expect(showActivity).toHaveCount(1);

  // A live screen keeps Watch and Stop. Its Activity tab takes over the unread mark.
  await page.evaluate(() =>
    window.gramMock!.simulateComputerScreen({ threadId: "t-flaky" as never, action: "Typed" }),
  );
  await expect(chip).toHaveAccessibleName("Watch screen · live");
  await expect(showActivity).toHaveCount(1);
  await chip.click();
  await expect(side).toHaveAttribute("data-tab", "screen");
  await expect(showActivity).toHaveCount(0);
  const tab = side.getByRole("tab", { name: /Activity/ });
  await expect(tab).toHaveAccessibleName(/New activity/);
  await tab.click();
  await expect(tab).toHaveAccessibleName("Activity");
  await side.getByRole("button", { name: "Stop" }).click();
  await side.getByRole("button", { name: "Minimise" }).click();
  await openTools(bubble);
  await activity.click();
  await expect(side).toHaveAttribute("data-tab", "activity");
  await expect(chip).toHaveCount(0);
  await expect(activity).toHaveCount(0);
  await expect(showActivity).toHaveCount(0);
});

test("folded Activity can reopen after switching to a workspace without a composer", async ({
  page,
}) => {
  await page.addInitScript(() => sessionStorage.setItem("gram.mock.orchestration", "realistic"));
  await page.goto("/");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.evaluate(async () => {
    const mock = window.gramMock!;
    const [home] = await mock.listProjects();
    await mock.saveWorkspace({
      name: "No composer",
      projectIds: [home!.id],
      homeProjectId: home!.id,
    });
  });
  await page.keyboard.press("ControlOrMeta+Alt+6");
  const avatar = page.getByTestId("companion-avatar");
  await avatar.click();
  const activity = page
    .getByRole("button", { name: "Show activity" })
    .and(page.locator(':not([data-testid="show-activity"])'));
  await openTools(page.getByTestId("companion-bubble"));
  await activity.click();
  const side = page.getByTestId("companion-side");
  await side.getByRole("button", { name: "Minimise" }).click();
  await page.keyboard.press("Escape");
  await avatar.click({ button: "right" });
  await page.getByRole("radio", { name: /No composer/ }).click();
  await page.keyboard.press("Escape");
  await avatar.click();
  await expect(page.getByRole("button", { name: "Start orchestrator" })).toBeVisible();
  await expect(page.locator("#companion-input")).toHaveCount(0);
  await expect(activity).toHaveCount(0);
  const status = page.getByTestId("companion-topline");
  await status.press("Enter");
  await expect(
    page.getByTestId("companion-peek").getByRole("button", { name: "Show activity" }),
  ).toBeVisible();
  await expect(activity).toHaveCount(1);
  await expect(page.getByTestId("companion-activity")).toHaveCount(0);
  await activity.press("Enter");
  await expect(side).toHaveAttribute("data-tab", "activity");
  await expect(activity).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(side).toHaveCount(0);
  await expect(status).toBeFocused();
});

const openWithRun = async (page: Page) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-deps");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByTestId("companion-avatar").click();
  const bubble = page.getByTestId("companion-bubble");
  const threadId = (await bubble.getAttribute("data-thread-id"))!;
  await page.evaluate(
    ([id, sent]) => {
      window.gramMock!.simulateMessage(
        id as never,
        { id: "m-companion-working", role: "assistant", parts: sent } as never,
      );
      window.gramMock!.simulateStatus(id as never, "running");
    },
    [threadId, [bashStep("the build", "input-available")]] as const,
  );
  await page.mouse.move(5, 790);
  const working = bubble.getByTestId("companion-working");
  await expect(working).toHaveAttribute("data-running", "true");
  return working;
};

const glyphMotion = (working: Locator) =>
  working.evaluate((element) => {
    const glyph = element.querySelector("svg.companion-glyph");
    const lit = glyph?.querySelector(".companion-glyph-on");
    return {
      kind: glyph?.getAttribute("data-kind"),
      ghosts: glyph?.querySelectorAll(".companion-glyph-ghost").length ?? 0,
      opacity: getComputedStyle(element).opacity,
      animation: lit === null || lit === undefined ? "" : getComputedStyle(lit).animationName,
    };
  });

test("while a run goes on, the top line shows the working glyph at rest, its ring fading round", async ({
  page,
}) => {
  const working = await openWithRun(page);
  await expect.poll(async () => (await glyphMotion(working)).opacity).toBe("1");
  const motion = await glyphMotion(working);
  expect(motion.kind).toBe("working");
  expect(motion.ghosts).toBeGreaterThan(0);
  expect(motion.animation).toBe("companion-glyph-breathe");
});

test("the system's reduced motion keeps the working glyph still", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const working = await openWithRun(page);
  await expect.poll(async () => (await glyphMotion(working)).opacity).toBe("1");
  const motion = await glyphMotion(working);
  expect(motion.kind).toBe("working");
  expect(motion.animation).toBe("none");
});

test("asks open a decision view in place of the chat, step one by one, and answer in place", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  // Questions and plans keep the decision view; approvals answer in the dock instead.
  await page.evaluate(
    () =>
      void window.gramMock!.simulateRequest(
        "t-flaky" as never,
        {
          kind: "question",
          id: "r-decide-question",
          questions: [
            {
              question: "Retry for 24 hours, or 72?",
              header: "Retries",
              multiSelect: false,
              options: [
                { label: "24 hours", description: "" },
                { label: "72 hours", description: "" },
              ],
            },
          ],
        } as never,
      ),
  );
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByTestId("companion-avatar").click();
  const asks = page.getByTestId("companion-ask").first();
  await expect(asks).toBeVisible();
  await asks.click();

  const decide = page.getByTestId("companion-decide");
  await expect(decide).toBeVisible();
  await expect(page.getByTestId("companion-bubble")).toHaveCount(0);
  await expect(decide).not.toHaveAttribute("data-kind", "approval");
  const position = decide.getByTestId("companion-decide-position");
  await expect(position).toHaveText(/^1 of \d+$/);
  await decide.getByRole("button", { name: "Next" }).click();
  await expect(position).toHaveText(/^2 of \d+$/);
  await decide.getByRole("button", { name: "Previous" }).click();
  const titleOf = decide.getByTestId("companion-decide-title");
  for (let step = 0; step < 6; step++) {
    if ((await titleOf.textContent()) === "Retry for 24 hours, or 72?") break;
    await decide.getByRole("button", { name: "Next" }).click();
  }
  await expect(titleOf).toHaveText("Retry for 24 hours, or 72?");
  await decide.getByTestId("companion-decide-option").first().click();
  await expect(titleOf).not.toHaveText("Retry for 24 hours, or 72?");

  await decide.getByRole("button", { name: "Back to the chat" }).click();
  await expect(page.getByTestId("companion-bubble")).toBeVisible();
  await expect(asks).toBeVisible();
});

test("asks stack at the top of the chat, newest first, folded to one card until opened", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByTestId("companion-avatar").click();
  const bubble = page.getByTestId("companion-bubble");
  const stack = bubble.getByTestId("companion-ask-stack");
  await expect(stack).toBeVisible();
  const count = async () => Number(await stack.getAttribute("data-count"));
  await expect.poll(count).toBeGreaterThan(1);
  const cards = stack.getByTestId("companion-ask");
  await expect(cards).toHaveCount(1);

  const top = (await stack.boundingBox())!;
  const history = (await bubble.getByTestId("companion-history").boundingBox())!;
  expect(top.y + top.height).toBeLessThanOrEqual(history.y);

  await stack.getByTestId("companion-ask-more").click();
  await expect.poll(async () => (await cards.count()) === (await count())).toBe(true);
  const times = await cards.evaluateAll((each) =>
    each.map((card) => Number((card as HTMLElement).dataset["at"] ?? -1)),
  );
  expect(times).toEqual(times.toSorted((a, b) => b - a));

  const where = (await cards.first().getByTestId("companion-ask-where").textContent()) ?? "";
  const before = await count();
  await cards.first().click();
  const decide = page.getByTestId("companion-decide");
  const position = decide.getByTestId("companion-decide-position");
  await expect(position).toHaveText(/^\d+ of \d+$/);
  const shownAt = async () => {
    const [at, total] = ((await position.textContent()) ?? "").split(" of ").map(Number);
    return { at, arrived: (total ?? 0) - before };
  };
  await expect
    .poll(async () => {
      const { at, arrived } = await shownAt();
      return arrived >= 0 && at === arrived + 1;
    })
    .toBe(true);
  await expect(decide.getByTestId("companion-decide-where")).toHaveText(where);
});

test("a drag whose release never arrives ends on blur or a buttonless move, never stays held", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  const anchor = page.getByTestId("companion-anchor");
  const box = (await page.getByTestId("companion-avatar").boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 60, cy + 60, { steps: 6 });
  await expect(anchor).toHaveAttribute("data-dragging", "true");
  await page.getByTestId("companion-avatar").dispatchEvent("pointercancel", {
    pointerId: 42,
    pointerType: "touch",
  });
  await expect(anchor).toHaveAttribute("data-dragging", "true");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(anchor).not.toHaveAttribute("data-dragging", "true");
  await page.mouse.up();

  // The drag's end snaps the icon to a dock, sliding there; a grab taken mid-slide misses it.
  await settled(page.getByTestId("companion-avatar"));
  const again = (await page.getByTestId("companion-avatar").boundingBox())!;
  const ax = again.x + again.width / 2;
  const ay = again.y + again.height / 2;
  await page.mouse.move(ax, ay);
  await page.mouse.down();
  await page.mouse.move(ax - 60, ay + 60, { steps: 6 });
  await expect(anchor).toHaveAttribute("data-dragging", "true");
  await page.getByTestId("companion-avatar").dispatchEvent("pointermove", {
    pointerId: 1,
    pointerType: "mouse",
    buttons: 0,
    clientX: ax - 70,
    clientY: ay + 70,
  });
  await expect(anchor).not.toHaveAttribute("data-dragging", "true");
  await page.mouse.up();
});

/** Waits until the element's box holds still for ten frames: loaded, laid out and done animating. */
const settled = (locator: Locator) =>
  locator.evaluate(
    (element) =>
      new Promise<void>((resolve) => {
        let last = "";
        let still = 0;
        const check = () => {
          const box = element.getBoundingClientRect();
          const now = `${box.x},${box.y},${box.width},${box.height}`;
          still = now === last ? still + 1 : 0;
          last = now;
          if (still >= 10) resolve();
          else requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      }),
  );

test("the chat resizes from its free corner, keeps the size after a reload, and a double-click fits it again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-docs");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByTestId("companion-avatar").click();
  const bubble = page.getByTestId("companion-bubble");
  await expect(bubble).toBeVisible();
  await settled(bubble);
  const before = (await bubble.boundingBox())!;
  const handle = bubble.getByTestId("companion-resize");
  await handle.hover();
  const grip = (await handle.boundingBox())!;
  const gx = grip.x + grip.width / 2;
  const gy = grip.y + grip.height / 2;
  const pressed = (await bubble.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(gx - 80, gy + 60, { steps: 8 });
  await page.mouse.up();
  const after = (await bubble.boundingBox())!;
  expect(after.width).toBeGreaterThan(pressed.width + 60);
  expect(Math.abs(after.x + after.width - (pressed.x + pressed.width))).toBeLessThan(2);

  await page.reload();
  await page.getByTestId("companion-avatar").click();
  await expect(bubble).toBeVisible();
  await settled(bubble);
  const kept = (await bubble.boundingBox())!;
  expect(Math.abs(kept.width - after.width)).toBeLessThan(2);
  expect(Math.abs(kept.height - after.height)).toBeLessThan(2);

  await bubble.getByTestId("companion-resize").dblclick();
  await expect
    .poll(async () => Math.round((await bubble.boundingBox())!.width))
    .toBe(Math.round(before.width));
});

test("a right-click on the icon opens Customize; the background opacity applies as it moves and is kept", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");

  const avatar = page.getByTestId("companion-avatar");
  await avatar.click({ button: "right" });
  const customize = page.getByTestId("companion-customize");
  await expect(customize).toBeVisible();
  await expect(page.getByTestId("companion-bubble")).toHaveCount(0);

  const backdrop = () =>
    page.evaluate(() => document.documentElement.style.getPropertyValue("--companion-backdrop"));
  await expect(customize.getByText("90%")).toBeVisible();
  await page.getByTestId("companion-backdrop").fill("0.45");
  await expect(customize.getByText("45%")).toBeVisible();
  await expect.poll(backdrop).toBe("45%");

  await page.reload();
  await expect.poll(backdrop).toBe("45%");
  await avatar.click({ button: "right" });
  await expect(customize.getByText("45%")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(customize).toHaveCount(0);
  await avatar.click({ button: "right" });
  await avatar.click();
  await expect(customize).toHaveCount(0);
  await expect(page.getByTestId("companion-bubble")).toBeVisible();

  await avatar.click({ button: "right" });
  await page.getByTestId("companion-reconnect").click();
  await expect(customize.getByText(/^Reconnect(ed|s after this turn)$/)).toBeVisible();
  await page.getByTestId("companion-reset-backdrop").click();
  await expect(customize.getByText("90%")).toBeVisible();
  await expect.poll(backdrop).toBe("");
  await expect(page.getByTestId("companion-reset-backdrop")).toBeDisabled();
});

test("Customize switches the orchestrator the companion talks to, and the switch is kept", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  const setup = page.getByTestId("companion-setup");
  await page.getByTestId("companion-enter").click();
  await setup.getByTestId("companion-setup-new").click();
  await setup.getByTestId("companion-setup-name").fill("Companion one");
  await setup.getByTestId("companion-setup-on").click();
  await expect(page.getByTestId("companion")).toHaveAttribute("data-companion-overlay", "true");
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.getByRole("button", { name: /^More/ }).first().click();
  await page.getByTestId("menu-view").click();
  await page.getByTestId("menu-companion").click();
  await setup.getByTestId("companion-setup-new").click();
  await setup.getByTestId("companion-setup-name").fill("Companion two");
  await setup.getByTestId("companion-setup-on").click();
  await expect(page.getByTestId("companion")).toHaveAttribute("data-companion-overlay", "true");

  const avatar = page.getByTestId("companion-avatar");
  const bubble = page.getByTestId("companion-bubble");
  await avatar.click();
  const first = await bubble.getAttribute("data-thread-id");
  expect(first).toBeTruthy();
  await page.keyboard.press("Escape");

  await avatar.click({ button: "right" });
  await expect(
    page.locator("[data-testid=companion-workspace][aria-checked=true]"),
  ).toHaveAttribute("data-workspace-id", "*");
  const other = page
    .locator(
      `[data-testid=companion-workspace][aria-checked=false][data-orchestrator-id]:not([data-orchestrator-id="${first}"])`,
    )
    .first();
  const second = await other.getAttribute("data-orchestrator-id");
  const picked = await other.getAttribute("data-workspace-id");
  expect(second).toBeTruthy();
  expect(second).not.toBe(first);
  await other.click();
  await expect(
    page.locator(`[data-testid=companion-workspace][data-orchestrator-id="${second}"]`),
  ).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");

  await avatar.click();
  await expect(bubble).toHaveAttribute("data-thread-id", second!);

  // The mock API forgets workspaces made in the test when the page reloads; the choice is kept.
  await page.reload();
  const kept = await page.evaluate(
    () =>
      (
        JSON.parse(localStorage.getItem("gram.companion") ?? "{}") as {
          state?: { workspaceId?: string };
        }
      ).state?.workspaceId,
  );
  expect(kept).toBe(picked);
});

test("All workspaces gathers both orchestrators' asks, each answer goes home, and typing picks one", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  const setup = page.getByTestId("companion-setup");
  for (const [index, name] of ["Layer one", "Layer two"].entries()) {
    if (index === 0) await page.getByTestId("companion-enter").click();
    else {
      await page.keyboard.press("ControlOrMeta+Alt+6");
      await expect(page.getByTestId("app-shell")).toBeVisible();
      await page.getByRole("button", { name: /^More/ }).first().click();
      await page.getByTestId("menu-view").click();
      await page.getByTestId("menu-companion").click();
    }
    await setup.getByTestId("companion-setup-new").click();
    await setup.getByTestId("companion-setup-name").fill(name);
    await setup.getByTestId("companion-setup-on").click();
    await expect(page.getByTestId("companion")).toHaveAttribute("data-companion-overlay", "true");
  }

  const avatar = page.getByTestId("companion-avatar");
  await avatar.click({ button: "right" });
  const choice = (name: string) =>
    page.locator("[data-testid=companion-workspace]").filter({ hasText: name });
  await expect(choice("All workspaces")).toHaveAttribute("aria-checked", "true");
  const one = (await choice("Layer one").getAttribute("data-workspace-id"))!;
  const two = (await choice("Layer two").getAttribute("data-workspace-id"))!;
  const oneOrchestrator = (await choice("Layer one").getAttribute("data-orchestrator-id"))!;
  const twoOrchestrator = (await choice("Layer two").getAttribute("data-orchestrator-id"))!;
  await page.keyboard.press("Escape");

  const count = page.getByTestId("companion-count");
  const before = (await count.count()) === 0 ? 0 : Number(await count.textContent());
  await page.evaluate(
    ([first, second]) => {
      const mock = window.gramMock!;
      const record = window as unknown as {
        answers: { question: string; workspaceId: string }[];
        sends: string[];
      };
      record.answers = [];
      record.sends = [];
      const answerQuestion = mock.answerQuestion.bind(mock);
      mock.answerQuestion = (input) => {
        record.answers.push({ question: input.question, workspaceId: input.workspaceId });
        return answerQuestion(input);
      };
      const send = mock.send.bind(mock);
      mock.send = (threadId, input) => {
        record.sends.push(`${threadId}: ${input.text}`);
        return send(threadId, input);
      };
      mock.simulateAskUser(first as never, {
        question: "Ship layer one?",
        options: [{ label: "Ship one" }, { label: "Hold one" }],
      });
      mock.simulateAskUser(second as never, {
        question: "Ship layer two?",
        options: [{ label: "Ship two" }, { label: "Hold two" }],
      });
    },
    [one, two] as const,
  );

  await page.mouse.move(800, 450);
  await expect(count).toHaveText(String(Math.min(before + 2, 9)));
  await expect(page.getByTestId("companion-drop-heading")).toContainText(
    /Needs you · Layer (one|two)/,
  );

  await avatar.click();
  await page.getByTestId("companion-ask").first().click();
  const decide = page.getByTestId("companion-decide");
  const answered = new Set<string>();
  for (let step = 0; step < 12 && answered.size < 2; step++) {
    await expect(decide).toBeVisible();
    const title = (await decide.getByTestId("companion-decide-title").textContent()) ?? "";
    const word = /Ship layer (one|two)\?/.exec(title)?.[1];
    if (word === undefined || answered.has(word)) {
      await decide.getByRole("button", { name: "Next" }).click();
      continue;
    }
    await expect(decide.getByTestId("companion-decide-where")).toContainText(`Layer ${word}`);
    await decide.getByRole("button", { name: `Ship ${word}` }).click();
    answered.add(word);
  }
  expect([...answered].toSorted()).toEqual(["one", "two"]);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { answers: { question: string; workspaceId: string }[] }).answers
          .map((each) => `${each.question}=${each.workspaceId}`)
          .toSorted(),
      ),
    )
    .toEqual([`Ship layer one?=${one}`, `Ship layer two?=${two}`].toSorted());
  const sends = () => page.evaluate(() => (window as unknown as { sends: string[] }).sends);
  const sent = await sends();
  expect(sent.filter((each) => each.includes("Ship one"))).toEqual([
    expect.stringMatching(new RegExp(`^${oneOrchestrator}: `)),
  ]);
  expect(sent.filter((each) => each.includes("Ship two"))).toEqual([
    expect.stringMatching(new RegExp(`^${twoOrchestrator}: `)),
  ]);

  if (await decide.isVisible())
    await decide.getByRole("button", { name: "Back to the chat" }).click();
  if (!(await page.getByTestId("companion-bubble").isVisible())) await avatar.click();
  const bubble = page.getByTestId("companion-bubble");
  await bubble.getByTestId("companion-send-to").selectOption(one);
  await expect(bubble).toHaveAttribute("data-thread-id", oneOrchestrator);
  await bubble.getByLabel("Message the orchestrator").fill("For layer one");
  await bubble.getByLabel("Message the orchestrator").press("Enter");
  await expect.poll(async () => (await sends()).at(-1)).toBe(`${oneOrchestrator}: For layer one`);
});

test("do not disturb holds a new ask back with a count, and it drops when turned off", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(2026, 5, 15, 10, 0));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.getByTestId("companion-enter").click();
  const setup = page.getByTestId("companion-setup");
  await setup.getByTestId("companion-setup-new").click();
  await setup.getByTestId("companion-setup-name").fill("Quiet layer");
  await setup.getByTestId("companion-setup-on").click();
  await expect(page.getByTestId("companion")).toHaveAttribute("data-companion-overlay", "true");

  const workspace = await page.evaluate(
    async () =>
      (await window.gramMock!.listWorkspaces()).find((w) => w.workspace.name === "Quiet layer")!
        .workspace.id,
  );
  const avatar = page.getByTestId("companion-avatar");
  await avatar.click({ button: "right" });
  await page.locator("[data-testid=companion-dnd-choice][data-choice='1h']").click();
  await expect(page.getByTestId("companion-dnd-until")).toContainText(/until \d\d:\d\d/);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("companion-dnd-mark")).toBeVisible();

  await page.evaluate((id) => {
    window.gramMock!.simulateAskUser(id, {
      question: "Hold or ship?",
      options: [{ label: "Ship" }, { label: "Hold" }],
    });
  }, workspace);
  await page.mouse.move(640, 400);
  const count = page.getByTestId("companion-count");
  await expect(count).toBeVisible();
  await expect(page.getByTestId("companion-drop")).toHaveCount(0);

  await avatar.click({ button: "right" });
  await page.getByTestId("companion-dnd-end").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("companion-dnd-mark")).toHaveCount(0);
  await expect(page.getByTestId("companion-drop-heading")).toContainText("Needs you");
});

const figureStill = (page: Page) =>
  page
    .getByTestId("companion-figure")
    .locator("[data-intensity]")
    .first()
    .getAttribute("data-intensity");

test("Animations off in Customize keeps the icon and the working glyph still, and stays off after a reload", async ({
  page,
}) => {
  const working = await openWithRun(page);
  await expect
    .poll(async () => (await glyphMotion(working)).animation)
    .toBe("companion-glyph-breathe");
  expect(await figureStill(page)).not.toBe("still");

  await page.getByTestId("companion-avatar").click({ button: "right" });
  const toggle = page.getByTestId("companion-animations");
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await page.keyboard.press("Escape");
  await page.getByTestId("companion-avatar").click();
  const still = page.getByTestId("companion-bubble").getByTestId("companion-working");
  await expect.poll(async () => (await glyphMotion(still)).animation).toBe("none");
  await expect.poll(() => figureStill(page)).toBe("still");

  await page.reload();
  await expect.poll(() => figureStill(page)).toBe("still");
  await page.getByTestId("companion-avatar").click({ button: "right" });
  await expect(page.getByTestId("companion-animations")).not.toBeChecked();
});

test("an idle chat shows no status icon: no idle glyph on the top line, no task endings or live marks in the chat", async ({
  page,
}) => {
  await page.addInitScript(() => sessionStorage.setItem("gram.mock.orchestration", "realistic"));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByTestId("companion-avatar").click();
  const bubble = page.getByTestId("companion-bubble");
  await expect(bubble).toBeVisible();
  const history = bubble.getByTestId("companion-history");
  await expect(history).toBeVisible();
  await expect(history.getByTestId("companion-ending")).toHaveCount(0);
  await expect(bubble.locator(".companion-tools [data-live]")).toHaveCount(0);
  const working = bubble.getByTestId("companion-working");
  if ((await working.count()) > 0) await expect(working).toHaveAttribute("data-running", "true");
});

test("the talk is open whenever the chat is, with no button to fold it; a dragged size holds after the pointer leaves and a click elsewhere", async ({
  page,
}) => {
  await page.clock.install();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-docs");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByTestId("companion-avatar").click();
  const bubble = page.getByTestId("companion-bubble");
  await expect(bubble).toBeVisible();
  await expect(bubble.getByTestId("companion-history")).toBeVisible();
  await bubble.getByTestId("companion-more").click();
  await expect(bubble.getByTestId("companion-talk")).toHaveCount(0);
  await expect(bubble.getByTestId("companion-reply-icon")).toHaveCount(0);
  await expect(bubble.getByRole("button", { name: /fold the talk/iu })).toHaveCount(0);
  const handle = bubble.getByTestId("companion-resize");
  let last = "";
  const unchanged = async () => {
    const now = JSON.stringify(await bubble.boundingBox());
    const same = now === last;
    last = now;
    return same;
  };
  await expect.poll(unchanged, { intervals: [200] }).toBe(true);
  await handle.hover();
  const grip = (await handle.boundingBox())!;
  const pressed = (await bubble.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 - 80, grip.y + grip.height / 2 + 120, {
    steps: 8,
  });
  await page.mouse.up();
  const after = (await bubble.boundingBox())!;
  expect(after.width).toBeGreaterThan(pressed.width + 60);
  expect(after.height).toBeGreaterThan(pressed.height + 60);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("gram.companion") ?? ""))
    .toMatch(/"chat":\{"width":\d+,"height":\d+\}/u);
  await page.mouse.click(8, 8);
  await page.mouse.move(640, 8);
  await page.clock.runFor(1500);
  await expect(bubble.getByTestId("companion-history")).toBeVisible();
  const kept = (await bubble.boundingBox())!;
  expect(Math.abs(kept.width - after.width)).toBeLessThan(2);
  expect(Math.abs(kept.height - after.height)).toBeLessThan(2);
});
