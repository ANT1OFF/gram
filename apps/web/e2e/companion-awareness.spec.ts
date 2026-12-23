import { expect, test, type Locator, type Page } from "@playwright/test";

// The companion knowing what the person is in, and looking when asked. The desktop shell is a
// fake: `window.gram.companion` answers what the compositor would, records each call, and holds a
// capture open until the test lets it finish. Nothing here reads or captures the host's screen.

const MOCK_SETTINGS_KEY = "gram.mock.settings";
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

interface Fake {
  readonly calls: {
    focused: unknown[];
    look: unknown[];
    awareness: unknown[];
    fit: { width: number; height: number; room?: { width: number; height: number } }[];
    passThrough: boolean[];
  };
  screen: { app: string; title?: string; hidden?: boolean };
  release: () => void;
}

const start = async (
  page: Page,
  settings: Record<string, unknown> = {},
  corner: "top-left" | "top-right" | "bottom-right" = "top-right",
) => {
  await page.addInitScript(
    ([key, more, png, at]) => {
      sessionStorage.setItem(key, JSON.stringify(more));
      let hold: Promise<void> = Promise.resolve();
      let release: (() => void) | undefined;
      const fake = {
        calls: {
          focused: [] as unknown[],
          look: [] as unknown[],
          awareness: [] as unknown[],
          fit: [] as { width: number; height: number }[],
          passThrough: [] as boolean[],
        },
        screen: { app: "Firefox", title: "PR #1188" } as Record<string, unknown>,
        release: () => release?.(),
        holdNext: () => {
          hold = new Promise((done) => {
            release = done;
          });
        },
      };
      (window as unknown as { fake: unknown }).fake = fake;
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      Object.defineProperty(window, "gram", {
        configurable: true,
        value: {
          platform: "linux",
          onMenu: () => () => {},
          onNotificationClick: () => () => {},
          onNotificationAction: () => () => {},
          withdrawNotification() {},
          notify() {},
          setBadge() {},
          setTitleBarTheme() {},
          setVibrancy() {},
          setMenuShortcuts() {},
          reportConnection() {},
          windowLayout: async () => null,
          setWindowLayout() {},
          listFonts: async () => [],
          openExternal: async () => true,
          copyText: async () => {},
          getPathForFile: () => "",
          updates: {
            autoCheck: async () => false,
            onProgress: () => () => {},
            check: async () => ({
              available: false,
              unavailable: true,
              currentVersion: "0.0.0",
              canSelfInstall: false,
            }),
          },
          companion: {
            isWindow: true,
            // Older shells can still report proximity before the pointer enters the button.
            onPointer(tell: (position: { near: boolean; rested: boolean }) => void) {
              tell({ near: true, rested: false });
              return () => {};
            },
            passThrough(on: boolean) {
              fake.calls.passThrough.push(on);
            },
            open: async () => {},
            close: async () => {},
            fit(size: { width: number; height: number }) {
              fake.calls.fit.push(size);
            },
            moveBy: async () => {},
            placement: async () => at,
            onClosed: () => () => {},
            setAwareness: (told: unknown) => {
              fake.calls.awareness.push(told);
            },
            focused: async () => {
              fake.calls.focused.push(true);
              return { ...fake.screen };
            },
            look: async (request: unknown) => {
              fake.calls.look.push(request);
              await hold;
              return { ok: true, png: bytes, app: "Firefox", title: "PR #1188" };
            },
          },
        },
      });
    },
    [MOCK_SETTINGS_KEY, settings, PNG, corner] as const,
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-deps");
  await page.getByTestId("companion-avatar").click();
  const bubble = page.getByTestId("companion-bubble");
  await expect(bubble).toBeVisible();
  return bubble;
};

const openTools = async (bubble: Locator) => {
  const more = bubble.getByTestId("companion-more");
  if ((await more.getAttribute("aria-expanded")) !== "true") await more.click();
};

const openTalk = async (bubble: Locator) => {
  await expect(bubble.getByTestId("companion-history")).toBeVisible();
};

const requests = (page: Page) =>
  page.evaluate(() => (window as unknown as { fake: Fake }).fake.calls.look);

const calls = (page: Page) =>
  page.evaluate(() => {
    const fake = (window as unknown as { fake: Fake }).fake;
    return { focused: fake.calls.focused.length, look: fake.calls.look.length };
  });

test("the bubble shows the talk and its box: a reply is there at once and stays after the pointer leaves, with no fold or talk button, and what goes with a message waits behind its own", async ({
  page,
}) => {
  await page.clock.install();
  const bubble = await start(page);
  const input = bubble.getByLabel("Message the orchestrator");
  await expect(input).toBeVisible();
  const paragraph = "A long paragraph about what the workers did and what is left for review. ";
  const reply = Array.from({ length: 14 }, (_, i) => `${i + 1}. ${paragraph.repeat(3)}`).join(
    "\n\n",
  );
  await page.evaluate(
    (text) =>
      window.gramMock!.simulateMessage(
        "t-deps" as never,
        { id: "m-rest-reply", role: "assistant", parts: [{ type: "text", text }] } as never,
      ),
    reply,
  );
  const history = bubble.getByTestId("companion-history");
  await expect(history).toContainText("A long paragraph about what the workers did");
  await expect(bubble.getByTestId("companion-reply-icon")).toHaveCount(0);
  await expect(bubble.getByTestId("companion-sends")).toHaveCount(0);
  await expect(bubble.getByTestId("companion-look-allowed")).toHaveCount(0);
  await page.mouse.move(5, 790);
  await page.clock.runFor(1500);
  await expect(history).toContainText("A long paragraph about what the workers did");
  const field = (await input.boundingBox())!;
  expect(field.height).toBeLessThan(40);

  await openTools(bubble);
  await expect(bubble.getByTestId("companion-talk")).toHaveCount(0);
  await bubble.getByTestId("companion-screen").click();
  await expect(bubble.getByTestId("companion-sends")).toContainText("Sends Firefox — PR #1188");
  await openTools(bubble);
  await bubble.getByTestId("companion-screen").click();
  await expect(bubble.getByTestId("companion-sends")).toHaveCount(0);
});

const divider = (bubble: Locator) =>
  bubble.locator("form").evaluate((form) => {
    const rule = getComputedStyle(form, "::before");
    return {
      width: parseFloat(rule.width),
      left: parseFloat(rule.left),
      right: parseFloat(rule.right),
      thickness: parseFloat(rule.height) * new DOMMatrix(rule.transform).d,
      mask: rule.maskImage,
    };
  });

test("the box shows a short prompt; its buttons sit behind the +, hovering shows none, the + opens them on one line, and typed text still wraps", async ({
  page,
}) => {
  const bubble = await start(page);
  const input = bubble.getByLabel("Message the orchestrator");
  const tools = bubble.getByTestId("companion-tools");
  const more = bubble.getByTestId("companion-more");
  await page.mouse.move(5, 790);
  const rest = (await input.boundingBox())!.height;
  const send = bubble.getByRole("button", { name: "Send" });
  await expect(send).toBeHidden();
  await expect(more).toHaveCSS("width", "44px");
  await expect(more).toHaveCSS("height", "44px");
  await input.blur();
  const rule = await divider(bubble);
  expect(rule).toEqual({ width: 316, left: 0, right: 0, thickness: 0.5, mask: "none" });
  await bubble.hover();
  await expect(tools).toBeHidden();
  await expect(bubble.getByTestId("companion-attach")).toBeHidden();
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(bubble.getByTestId("companion-attach")).toBeVisible();
  await expect.poll(async () => (await tools.boundingBox())?.width ?? 0).toBeGreaterThan(60);
  expect((await input.boundingBox())!.height).toBeLessThanOrEqual(rest + 1);
  await more.click();
  await expect(tools).toBeHidden();
  await expect(bubble.getByText(/Message the orchestrator/u)).toHaveCount(0);
  await expect(input).toHaveAttribute("placeholder", "Message");

  await input.fill(
    "A longer message that runs past one line of the box, so it has to wrap onto more.",
  );
  await expect.poll(async () => (await input.boundingBox())!.height).toBeGreaterThan(rest + 10);
  await expect(input).toBeFocused();
  expect(await divider(bubble)).toEqual(rule);
  await expect(send).toBeVisible();
  await expect(send).toHaveCSS("width", "44px");
  await expect(send).toHaveCSS("height", "44px");
  expect((await more.boundingBox())!.y).toEqual((await send.boundingBox())!.y);
});

test("at rest the header keeps its topic and status; Look sits in the box and shows in the row only while it looks", async ({
  page,
}) => {
  const bubble = await start(page);
  const row = bubble.locator(".companion-toprow");
  const icons = row.locator(".companion-icon, .companion-top-mark");
  await expect(icons).toHaveCount(0);
  await expect(row).toBeVisible();
  await expect(row.locator(".companion-topic")).toBeVisible();
  await expect(bubble.getByTestId("companion-peek")).toBeHidden();
  await expect(bubble.locator("form")).toBeVisible();
  const spacing = await bubble.evaluate(async (panel) => {
    await document.fonts.ready;
    await Promise.allSettled(panel.getAnimations().map((animation) => animation.finished));
    const height = (selector: string) =>
      panel.querySelector(selector)?.getBoundingClientRect().height ?? 0;
    return (
      panel.getBoundingClientRect().height -
      height("form") -
      height('[data-testid="companion-ask-stack"]') -
      height('[data-testid="companion-history"]') -
      height(".companion-toprow")
    );
  });
  expect(spacing).toBeLessThanOrEqual(48);

  await expect(row.getByTestId("companion-look")).toHaveCount(0);
  const look = bubble.getByTestId("companion-look");
  await openTools(bubble);
  await expect(look).toHaveAccessibleName("Look at Firefox — PR #1188");
  await page.evaluate(() => (window as unknown as { fake: { holdNext(): void } }).fake.holdNext());
  await look.click();
  await bubble
    .getByTestId("companion-look-ask")
    .getByRole("button", { name: "Just this once" })
    .click();
  await expect(row.getByTestId("companion-looking")).toBeVisible();
  await page.evaluate(() => (window as unknown as { fake: Fake }).fake.release());
  await expect(bubble.getByTestId("companion-capture")).toBeVisible();
  await expect(row).toBeVisible();
  await expect(row.locator(".companion-topic")).toBeVisible();
});

test("a sent message carries what the person is in, shown under it, titles hidden for listed apps", async ({
  page,
}) => {
  const bubble = await start(page);
  await openTalk(bubble);
  const sends = bubble.getByTestId("companion-sends");
  const screen = bubble.getByTestId("companion-screen");
  await openTools(bubble);
  await screen.click();
  await expect(sends).toContainText("Sends Firefox — PR #1188");
  const input = bubble.getByLabel("Message the orchestrator");
  await input.fill("Why is the panel blank?");
  await input.press("Enter");
  await expect(sends).toHaveCount(0);
  const note = bubble.getByTestId("companion-screen-note").last();
  await expect(note).toHaveText("Firefox — PR #1188");
  const told = await page.evaluate(
    () =>
      (window as unknown as { fake: Fake }).fake.calls.awareness.at(-1) as {
        hidden: string[];
      },
  );
  expect(told.hidden).toContain("1Password");

  await openTools(bubble);
  await screen.click();
  await sends.getByRole("button", { name: "Not this time" }).click();
  await expect(sends).toContainText("Not sending what you're in this time");
  await input.fill("Just this, no screen");
  await input.press("Enter");
  await expect(bubble.getByTestId("companion-own").last()).toContainText("Just this, no screen");
  await expect(bubble.getByTestId("companion-screen-note")).toHaveCount(1);

  await page.evaluate(() => {
    (window as unknown as { fake: Fake }).fake.screen = { app: "1Password", hidden: true };
  });
  await input.blur();
  await input.focus();
  await openTools(bubble);
  await screen.click();
  await expect(sends).toContainText("Sends 1Password, title hidden");
  await input.fill("And now?");
  await input.press("Enter");
  await expect(bubble.getByTestId("companion-screen-note").last()).toHaveText(
    "1Password · title hidden",
  );
});

test("the first look in a thread asks with a card; Don't takes nothing, Allow looks with a mark", async ({
  page,
}) => {
  const bubble = await start(page);
  await openTools(bubble);
  await bubble.getByTestId("companion-look").click();
  const ask = bubble.getByTestId("companion-look-ask");
  await expect(ask).toContainText("Look at Firefox — PR #1188?");
  await ask.getByRole("button", { name: "Don't" }).click();
  await expect(ask).toHaveCount(0);
  expect((await calls(page)).look).toBe(0);

  await openTools(bubble);
  await bubble.getByTestId("companion-look").click();
  await page.evaluate(() =>
    (window as unknown as { fake: { holdNext: () => void } }).fake.holdNext(),
  );
  await bubble
    .getByTestId("companion-look-ask")
    .getByRole("button", { name: "Allow in this thread" })
    .click();
  await expect(bubble.getByTestId("companion-looking")).toBeVisible();
  await expect(page.getByTestId("companion")).toHaveAttribute("data-looking", "true");
  await page.evaluate(() => (window as unknown as { fake: Fake }).fake.release());
  await expect(bubble.getByTestId("companion-looking")).toHaveCount(0);
  await expect(page.getByTestId("companion")).not.toHaveAttribute("data-looking", "true");
  const capture = bubble.getByTestId("companion-capture");
  await expect(capture).toContainText("Firefox — PR #1188.png");
  await capture.getByRole("button", { name: "Remove the picture" }).click();
  await expect(capture).toHaveCount(0);
  expect(await requests(page)).toEqual([{ trigger: "control", expect: "Firefox — PR #1188" }]);

  const allowed = bubble.getByTestId("companion-look-allowed");
  await expect(allowed).toHaveCount(0);
  await openTools(bubble);
  await bubble.getByTestId("companion-screen").click();
  await expect(allowed).toBeVisible();
  await allowed.getByRole("button", { name: "Stop" }).click();
  await expect(allowed).toHaveCount(0);
  await openTools(bubble);
  await bubble.getByTestId("companion-look").click();
  await expect(bubble.getByTestId("companion-look-ask")).toBeVisible();
  expect((await calls(page)).look).toBe(1);
});

test("words that ask for a look hold the picture for review, and send only on the next Enter", async ({
  page,
}) => {
  const bubble = await start(page, { companion: { look: "allow" } });
  await openTalk(bubble);
  const input = bubble.getByLabel("Message the orchestrator");
  const own = bubble.getByTestId("companion-own");
  const before = await own.count();

  await input.fill("can you look at this error: TypeError");
  await input.press("Enter");
  await expect(own).toHaveCount(before + 1);
  expect((await calls(page)).look).toBe(0);
  await expect(bubble.getByTestId("companion-capture")).toHaveCount(0);

  await input.fill("look at this");
  await input.press("Enter");
  const capture = bubble.getByTestId("companion-capture");
  await expect(capture).toContainText("Firefox — PR #1188.png");
  await expect(input).toHaveValue("look at this");
  await expect(own).toHaveCount(before + 1);

  await input.press("Enter");
  await expect(own).toHaveCount(before + 2);
  await expect(own.last().getByRole("list", { name: "Attached files" })).toContainText(
    "Firefox — PR #1188.png",
  );
  await expect(capture).toHaveCount(0);
  expect(await requests(page)).toEqual([{ trigger: "message", unasked: true }]);

  await input.fill("look at this");
  await input.press("Enter");
  await expect(capture).toBeVisible();
  await capture.getByRole("button", { name: "Remove the picture" }).click();
  await input.press("Enter");
  await expect(own).toHaveCount(before + 3);
  await expect(own.last().getByRole("list", { name: "Attached files" })).toHaveCount(0);
  expect((await calls(page)).look).toBe(2);

  await bubble.getByTestId("companion-file-input").setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("the file they mean"),
  });
  await input.fill("check this");
  await input.press("Enter");
  await expect(own).toHaveCount(before + 4);
  await expect(own.last().getByRole("list", { name: "Attached files" })).toContainText("notes.txt");
  expect((await calls(page)).look).toBe(2);
});

test("with both turned off, nothing of the screen is read and there is no look", async ({
  page,
}) => {
  const bubble = await start(page, { companion: { ambient: false, look: "off" } });
  await expect(bubble.getByTestId("companion-look")).toHaveCount(0);
  await expect(bubble.getByTestId("companion-sends")).toHaveCount(0);
  await expect(bubble.getByTestId("companion-screen")).toHaveCount(0);
  await openTalk(bubble);
  const input = bubble.getByLabel("Message the orchestrator");
  await input.fill("look at this");
  await input.press("Enter");
  await expect(bubble.getByTestId("companion-own").last()).toContainText("look at this");
  await expect(bubble.getByTestId("companion-screen-note")).toHaveCount(0);
  expect(await calls(page)).toEqual({ focused: 0, look: 0 });
});

test("Look is an icon in the message box that shows only while the window it would look at can be looked at", async ({
  page,
}) => {
  const bubble = await start(page);
  const look = bubble.locator("form").getByTestId("companion-look");
  await openTools(bubble);
  await expect(look).toBeVisible();
  await expect(look).toHaveAccessibleName("Look at Firefox — PR #1188");
  await expect(look).toHaveText("");

  const input = bubble.getByLabel("Message the orchestrator");
  const into = async (screen: { app: string; title?: string; hidden?: boolean }) => {
    await page.evaluate((now) => {
      (window as unknown as { fake: Fake }).fake.screen = now;
    }, screen);
    await input.blur();
    await input.focus();
  };
  await into({ app: "1Password", hidden: true });
  await expect(look).toHaveCount(0);
  await into({ app: "Firefox", title: "PR #1188" });
  await expect(look).toBeVisible();
});

for (const corner of ["top-right", "bottom-right"] as const) {
  test(`${corner}: the top line's peek leaves fresh and folded Activity clickable`, async ({
    page,
  }) => {
    await page.addInitScript((compact) => {
      sessionStorage.setItem("gram.mock.orchestration", "realistic");
      if (compact) {
        localStorage.setItem(
          "gram.companion",
          JSON.stringify({ state: { sizes: { chat: { width: 340, height: 270 } } }, version: 1 }),
        );
      }
    }, corner === "bottom-right");
    const bubble = await start(page, {}, corner);
    await expect(bubble.getByTestId("companion-activity")).toHaveCount(0);
    const activity = bubble.getByTestId("companion-activity-tool");
    await expect(activity).toBeHidden();
    await expect(activity).not.toHaveAttribute("data-mark");

    const line = bubble.getByTestId("companion-topline");
    await line.hover();
    const peek = bubble.getByTestId("companion-peek");
    await expect(peek).toBeVisible();
    const row = (await line.boundingBox())!;
    expect((await peek.boundingBox())!.y).toBeGreaterThanOrEqual(row.y + row.height);

    const receivesClick = () =>
      activity.evaluate((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      });
    await openTools(bubble);
    expect(await receivesClick()).toBe(true);
    const side = page.getByTestId("companion-side");
    await activity.click({ timeout: 5_000 });
    await expect(side).toHaveAttribute("data-tab", "activity");
    await side.getByRole("button", { name: "Minimise" }).click();
    const input = bubble.locator("#companion-input");
    await input.fill("A draft\non three\nlines");
    await line.hover();
    await expect(peek).toBeVisible();
    const tasks = peek.getByTestId("companion-task");
    await expect(tasks.first()).toBeInViewport({ ratio: 0.9 });
    const lastTask = tasks.last();
    await lastTask.scrollIntoViewIfNeeded();
    await expect(lastTask).toBeInViewport();
    const more = (await bubble.getByTestId("companion-more").boundingBox())!;
    await expect(activity).toBeHidden();
    await openTools(bubble);
    const folded = (await activity.boundingBox())!;
    expect(folded.y + folded.height).toBeLessThanOrEqual(more.y);
    expect(await bubble.getByTestId("companion-more").boundingBox()).toEqual(more);
    expect(await receivesClick()).toBe(true);
    await activity.click({ timeout: 5_000 });
    await expect(side).toHaveAttribute("data-tab", "activity");
    await expect(input).toHaveValue("A draft\non three\nlines");
  });
}

test("minimum chat keeps the controls inside the bubble with a multiline draft", async ({
  page,
}) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("gram.mock.orchestration", "realistic");
    localStorage.setItem(
      "gram.companion",
      JSON.stringify({ state: { sizes: { chat: { width: 280, height: 200 } } }, version: 1 }),
    );
  });
  const bubble = await start(page, {}, "bottom-right");
  const activity = bubble.getByTestId("companion-activity-tool");
  await expect(activity).toBeHidden();
  const height = () => bubble.evaluate((panel: HTMLElement) => panel.offsetHeight);
  const startHeight = await height();
  expect(startHeight).toBe(200);
  const input = bubble.locator("#companion-input");
  await input.fill("A draft\non three\nlines");
  await expect(input).toBeFocused();
  expect(await divider(bubble)).toEqual({
    width: 268,
    left: 0,
    right: 0,
    thickness: 0.5,
    mask: "none",
  });
  const line = bubble.getByTestId("companion-topline");
  await line.hover();
  const peek = bubble.getByTestId("companion-peek");
  await expect(peek).toBeVisible();
  const inside = async () => {
    await openTools(bubble);
    await expect(activity).toBeVisible();
    const panel = (await bubble.boundingBox())!;
    for (const control of [activity, bubble.getByTestId("companion-more")]) {
      const button = (await control.boundingBox())!;
      expect(button.y + button.height).toBeLessThanOrEqual(panel.y + panel.height);
    }
  };
  await inside();
  await activity.click();
  const side = page.getByTestId("companion-side");
  await expect(side).toHaveAttribute("data-tab", "activity");
  await side.getByRole("button", { name: "Minimise" }).click();
  await inside();
  await input.fill("");
  await expect.poll(height).toBe(startHeight);
});

test("with the chat at its widest, the side panel fits the window's width cap and Minimise stays reachable", async ({
  page,
}) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("gram.mock.orchestration", "realistic");
    localStorage.setItem(
      "gram.companion",
      JSON.stringify({ state: { sizes: { chat: { width: 760, height: 520 } } }, version: 1 }),
    );
  });
  const bubble = await start(page);
  await openTools(bubble);
  await bubble.getByTestId("companion-activity-tool").click();
  const side = page.getByTestId("companion-side");
  await expect(side).toHaveAttribute("data-tab", "activity");

  const cap = 1040;
  const viewport = page.viewportSize()!;
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { fake: Fake }).fake.calls.fit.at(-1)?.width ?? 0),
    )
    .toBeGreaterThan(900);
  const asked = await page.evaluate(
    () => (window as unknown as { fake: Fake }).fake.calls.fit.at(-1)!.width,
  );
  expect(asked).toBeLessThanOrEqual(cap);
  const left = viewport.width - cap;
  for (const box of [
    (await side.boundingBox())!,
    (await side.getByRole("button", { name: "Minimise" }).boundingBox())!,
    (await bubble.boundingBox())!,
  ])
    expect(box.x).toBeGreaterThanOrEqual(left);

  await side.getByRole("button", { name: "Minimise" }).click();
  await expect(side).toHaveCount(0);
  await expect(bubble.getByTestId("companion-side-chip")).toHaveCount(0);
  await expect(bubble.getByTestId("companion-activity")).toHaveCount(0);
  await openTools(bubble);
  await bubble.getByTestId("companion-activity-tool").click();
  await expect(side).toHaveAttribute("data-tab", "activity");
});

test("the chat keeps the person's words and the replies to them, never what the orchestrator posts on its own", async ({
  page,
}) => {
  const bubble = await start(page);
  const threadId = (await bubble.getAttribute("data-thread-id"))!;
  await page.evaluate((id) => {
    const send = (message: unknown) =>
      window.gramMock!.simulateMessage(id as never, message as never);
    send({
      id: "m-own-ask",
      role: "user",
      parts: [{ type: "text", text: "How are the workers doing?" }],
    });
    send({
      id: "m-own-reply",
      role: "assistant",
      parts: [{ type: "text", text: "Two are done and one is in review." }],
    });
    send({
      id: "m-gram-notice",
      role: "user",
      metadata: { author: "server" },
      parts: [{ type: "text", text: "A worker reported: done." }],
    });
    send({
      id: "m-own-status",
      role: "assistant",
      parts: [{ type: "text", text: "Nothing needs you. Done: two. Still working: one." }],
    });
  }, threadId);
  await openTalk(bubble);
  const history = bubble.getByTestId("companion-history");
  await expect(history).toContainText("How are the workers doing?");
  await expect(history).toContainText("Two are done and one is in review.");
  await expect(history).not.toContainText("Nothing needs you");
  await expect(history).not.toContainText("A worker reported");
  await expect(history.getByTestId("companion-ending")).toHaveCount(0);
});

test("Customize fits under the window's height cap beside the icon and scrolls inside it, down to Close companion", async ({
  page,
}) => {
  await start(page);
  await page.getByTestId("companion-avatar").click({ button: "right" });
  const customize = page.getByTestId("companion-customize");
  await expect(customize).toBeVisible();
  const cap = 800;
  const box = (await customize.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(cap - 12);
  const close = customize.getByTestId("companion-close");
  await close.scrollIntoViewIfNeeded();
  const end = (await close.boundingBox())!;
  expect(end.y).toBeGreaterThanOrEqual(box.y);
  expect(end.y + end.height).toBeLessThanOrEqual(box.y + box.height + 1);
  const asked = await page.evaluate(
    () => (window as unknown as { fake: Fake }).fake.calls.fit.at(-1)!.height,
  );
  expect(asked).toBeLessThanOrEqual(cap);
});

test("what opens beside the icon stays hidden, its opening held, until the window has grown to fit it, and the window moves only once the hidden icon is drawn", async ({
  page,
}) => {
  const bubble = await start(page);
  await page.getByTestId("companion-avatar").click();
  await expect(bubble).toHaveCount(0);
  await page.setViewportSize({ width: 64, height: 64 });
  await page.evaluate(() => {
    const seen: { hidden: boolean; width: number; frame: number }[] = [];
    const sent: { width: number; frame: number }[] = [];
    let frames = 0;
    const tick = () => {
      frames += 1;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const bridge = (
      window as unknown as { gram: { companion: { fit: (size: { width: number }) => void } } }
    ).gram.companion;
    const fit = bridge.fit.bind(bridge);
    bridge.fit = (size) => {
      sent.push({ width: size.width, frame: frames });
      fit(size);
    };
    Object.assign(window, { held: seen, sent });
    new MutationObserver(() => {
      const root = document.documentElement;
      if (root.dataset["companionFitting"] === undefined) return;
      const avatar = document.querySelector("[data-testid=companion-avatar]");
      seen.push({
        hidden: avatar !== null && getComputedStyle(avatar).opacity === "0",
        width: window.innerWidth,
        frame: frames,
      });
    }).observe(document.documentElement, { attributeFilter: ["data-companion-fitting"] });
  });
  await page.getByTestId("companion-avatar").click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { sent: { width: number }[] }).sent.some((each) => each.width > 64),
      ),
    )
    .toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  const { held, sent } = await page.evaluate(() => {
    const seen = window as unknown as {
      held: { hidden: boolean; width: number; frame: number }[];
      sent: { width: number; frame: number }[];
    };
    return { held: seen.held, sent: seen.sent };
  });
  expect(held.length).toBeGreaterThan(0);
  expect(held[0]).toMatchObject({ hidden: true, width: 64 });
  const grow = sent.find((each) => each.width > 64)!;
  expect(grow.frame).toBeGreaterThan(held[0]!.frame);
  expect(grow.frame - held[0]!.frame).toBeLessThanOrEqual(2);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset["companionFitting"]))
    .toBeUndefined();
  await expect(bubble).toBeVisible();
});

const lastFit = (page: Page) =>
  page.evaluate(() => (window as unknown as { fake: Fake }).fake.calls.fit.at(-1)!);

const fitCount = (page: Page) =>
  page.evaluate(() => (window as unknown as { fake: Fake }).fake.calls.fit.length);

for (const corner of ["top-right", "bottom-right"] as const) {
  test(`hover at ${corner} keeps the button bright and clickable without moving the native window`, async ({
    page,
  }) => {
    await page.clock.install();
    const bubble = await start(page, {}, corner);
    const icon = page.getByTestId("companion-avatar");
    await icon.click();
    await expect(bubble).toHaveCount(0);
    await page.setViewportSize({ width: 64, height: 64 });
    await page.mouse.move(1, 32);
    await page.clock.runFor(300);
    const anchor = page.getByTestId("companion-anchor");
    await expect(anchor).toHaveCSS("opacity", "1");
    const before = await fitCount(page);
    for (const duration of [1000, 80]) {
      await page.mouse.move(32, 32);
      await page.clock.runFor(duration);
      await expect(icon).toHaveCSS("opacity", "1");
      await expect(icon).toHaveAttribute("title", /\S/);
      expect(await fitCount(page)).toBe(before);
      if (duration === 1000) await page.mouse.move(1, 32);
    }
    expect(
      await page.evaluate(() => (window as unknown as { fake: Fake }).fake.calls.passThrough),
    ).not.toContain(true);
    await page.mouse.click(32, 32);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(bubble).toBeVisible();
  });
}

test("a second pass over the desktop icon needs a fresh dwell before the hint resizes the window", async ({
  page,
}) => {
  await page.clock.install();
  const bubble = await start(page, {}, "top-left");
  const icon = page.getByTestId("companion-avatar");
  const hint = page.getByTestId("companion-hint");
  await icon.click();
  await page.mouse.move(400, 400);
  await icon.hover();
  await page.clock.runFor(700);
  await expect(hint).toBeVisible();
  await expect.poll(async () => (await lastFit(page)).width).toBeGreaterThan(64);
  expect((await lastFit(page)).height).toBe(64);
  await page.mouse.move(400, 400);
  await expect(hint).toHaveCount(0);
  await expect.poll(async () => (await lastFit(page)).width).toBe(64);
  const before = await fitCount(page);
  await icon.hover();
  await page.clock.runFor(150);
  await expect(hint).toHaveCount(0);
  expect(await fitCount(page)).toBe(before);

  // Passing, resting on and leaving the icon never dims it or lets a click through it.
  await page.clock.runFor(200);
  const anchor = page.getByTestId("companion-anchor");
  await expect(anchor).toHaveCSS("opacity", "1");
  await icon.click();
  await expect(bubble).toBeVisible();
  await icon.click();
  await expect(bubble).toHaveCount(0);
  await expect(anchor).toHaveCSS("opacity", "1");
  await page.mouse.move(400, 400);
  await page.clock.runFor(1_000);
  await expect(anchor).toHaveCSS("opacity", "1");
  await expect(anchor).not.toHaveAttribute("data-faded");
  expect(
    await page.evaluate(() => (window as unknown as { fake: Fake }).fake.calls.passThrough),
  ).not.toContain(true);
});

const frames = (page: Page, count = 3) =>
  page.evaluate(async (wait) => {
    for (let frame = 0; frame < wait; frame += 1)
      await new Promise((done) => requestAnimationFrame(done));
  }, count);

// The viewport stands in for the companion's window: the shell's part is played here by giving it
// the width the page last asked for, with as much of the room as it asked for.
const giveWindow = async (page: Page) => {
  const asked = await lastFit(page);
  const width = asked.width + (asked.room?.width ?? 0);
  await page.setViewportSize({ width, height: 800 });
  await frames(page);
  return width;
};

// A chat with a size of its own on a full-size screen: the browser under test reports the
// viewport as the screen, which would cap how large the chat may be dragged.
const sizedChat = (page: Page) =>
  page.addInitScript(() => {
    Object.defineProperty(window.screen, "availWidth", { get: () => 1920 });
    Object.defineProperty(window.screen, "availHeight", { get: () => 1080 });
    localStorage.setItem(
      "gram.companion",
      JSON.stringify({ state: { sizes: { chat: { width: 400, height: 360 } } }, version: 1 }),
    );
  });

const watchDrag = (page: Page) =>
  page.evaluate(() => {
    const seen = { hides: 0, outside: 0 };
    new MutationObserver(() => {
      if (document.documentElement.dataset["companionFitting"] !== undefined) seen.hides += 1;
    }).observe(document.documentElement, { attributeFilter: ["data-companion-fitting"] });
    const tick = () => {
      const box = document.querySelector("[data-testid=companion-bubble]")?.getBoundingClientRect();
      if (box !== undefined && (box.left < -1 || box.right > window.innerWidth + 1))
        seen.outside += 1;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    Object.assign(window, { dragSeen: seen });
  });

const dragSeen = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { dragSeen: { hides: number; outside: number } }).dragSeen,
  );

test("dragging the chat bigger from the icon's left never hides it: the window takes the drag's room once, holds still, and fits again on release", async ({
  page,
}) => {
  await sizedChat(page);
  const bubble = await start(page, {}, "top-left");
  await expect.poll(async () => (await lastFit(page)).width).toBeGreaterThan(64);
  await giveWindow(page);
  const grip = (await bubble.getByTestId("companion-resize").boundingBox())!;
  const from = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
  const wide = (await bubble.boundingBox())!.width;
  await watchDrag(page);
  const before = await fitCount(page);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await frames(page);
  await giveWindow(page);
  for (let step = 1; step <= 12; step += 1) {
    await page.mouse.move(from.x + step * 10, from.y);
    await frames(page, 2);
  }
  expect((await bubble.boundingBox())!.width).toBeCloseTo(wide + 120, -1);
  expect(await dragSeen(page)).toEqual({ hides: 0, outside: 0 });
  expect((await fitCount(page)) - before).toBe(1);
  await page.mouse.up();
  await expect.poll(async () => (await lastFit(page)).room).toBeUndefined();
  const end = (await bubble.boundingBox())!;
  expect((await lastFit(page)).width).toBeCloseTo(end.x + end.width + 12, -1);
});

test("dragging the chat bigger from the icon's right takes the room when the drag first needs it, then follows the pointer without hiding or refitting", async ({
  page,
}) => {
  await sizedChat(page);
  const bubble = await start(page);
  await expect.poll(async () => (await lastFit(page)).width).toBeGreaterThan(64);
  const fitted = await giveWindow(page);
  const grip = (await bubble.getByTestId("companion-resize").boundingBox())!;
  const from = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
  const wide = (await bubble.boundingBox())!.width;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y, { steps: 3 });
  await frames(page);
  expect((await bubble.boundingBox())!.width).toBeCloseTo(wide - 30, -1);
  expect((await lastFit(page)).room).toEqual({ width: 0, height: 0 });
  await page.mouse.move(from.x - 10, from.y, { steps: 4 });
  await expect.poll(async () => (await lastFit(page)).room?.width ?? 0).toBeGreaterThan(0);
  const moved = (await giveWindow(page)) - fitted;
  await page.mouse.move(from.x - 10 + moved, from.y);
  await frames(page);
  await watchDrag(page);
  const before = await fitCount(page);
  for (let step = 1; step <= 10; step += 1) {
    await page.mouse.move(from.x - 10 + moved - step * 10, from.y);
    await frames(page, 2);
  }
  expect((await bubble.boundingBox())!.width).toBeCloseTo(wide + 110, -1);
  expect(await dragSeen(page)).toEqual({ hides: 0, outside: 0 });
  expect(await fitCount(page)).toBe(before);
  await page.mouse.up();
  await expect.poll(async () => (await lastFit(page)).room).toBeUndefined();
});
