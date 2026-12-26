import { expect, test, type Page } from "@playwright/test";

import { sizeOf } from "./size";

// The companion over Gram's page: the page stays mounted and editable beneath it, keeps its draft,
// caret and scroll, takes the keyboard back when the companion closes, and never sees a key pressed
// in the companion. Mod+Enter sends once and goes back; a decision keeps its place as asks arrive.

const composerOf = (page: Page) => page.getByLabel("Message", { exact: true });

const recordSends = (page: Page, hold = false) =>
  page.evaluate((held) => {
    const mock = window.gramMock!;
    const record = window as unknown as {
      sends: string[];
      accepted: string[];
      release?: () => void;
    };
    record.sends = [];
    record.accepted = [];
    const gate = held
      ? new Promise<void>((done) => {
          record.release = done;
        })
      : Promise.resolve();
    const send = mock.send.bind(mock);
    mock.send = async (threadId, input) => {
      record.sends.push(input.text);
      await gate;
      const result = await send(threadId, input);
      record.accepted.push(input.text);
      return result;
    };
    const steer = mock.steer.bind(mock);
    mock.steer = async (threadId, input) => {
      record.sends.push(input.text);
      await gate;
      const result = await steer(threadId, input);
      record.accepted.push(input.text);
      return result;
    };
  }, hold);

const sends = (page: Page) => page.evaluate(() => (window as unknown as { sends: string[] }).sends);

const transcriptScroll = (page: Page, to?: number) =>
  page.evaluate((top) => {
    let at: Element | null = document.querySelector("[data-testid=transcript]");
    while (at !== null && at.scrollHeight <= at.clientHeight + 1) at = at.parentElement;
    if (at === null) return -1;
    if (top !== undefined) at.scrollTop = top;
    return at.scrollTop;
  }, to);

const openOverThread = async (page: Page) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  const composer = composerOf(page);
  await composer.fill("keep this draft");
  await composer.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 9));
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await expect(page.getByTestId("companion")).toHaveAttribute("data-companion-overlay", "true");
  return composer;
};

test("over the page: the page keeps its draft, caret and scroll, and gets the keyboard back on Escape", async ({
  page,
}) => {
  const composer = await openOverThread(page);
  await expect(composer).toBeFocused();
  // Once the turn has stopped to ask, the chat is longer than its view and nothing moves it.
  await expect(page.getByTestId("approval-allow")).toBeInViewport({ timeout: 20_000 });
  const scrolled = await transcriptScroll(page, 60);
  expect(scrolled).toBe(60);

  await page.getByTestId("companion-avatar").click();
  const bubble = page.getByTestId("companion-bubble");
  const input = bubble.getByLabel("Message the orchestrator");
  await expect(input).toBeFocused();
  await input.fill("half a question");
  await page.keyboard.press("Escape");

  await expect(bubble).toHaveCount(0);
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("keep this draft");
  expect(
    await composer.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]),
  ).toEqual([5, 9]);
  expect(await transcriptScroll(page)).toBe(scrolled);

  // Nonmodal: the page under the open chat still takes clicks and typing.
  await page.getByTestId("companion-avatar").click();
  await expect(bubble).toBeVisible();
  await composer.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and more");
  await expect(composer).toHaveValue("keep this draft and more");
  await expect(bubble).toBeVisible();
});

test("over the page: keys pressed in the companion never reach the page's shortcuts", async ({
  page,
}) => {
  await openOverThread(page);
  await page.getByTestId("companion-avatar").click();
  const bubble = page.getByTestId("companion-bubble");
  await bubble.getByTestId("companion-more").focus();
  await page.keyboard.press("?");
  await expect(page.getByTestId("shortcut-overlay")).toHaveCount(0);

  // The same `?` from the page opens the page's own overlay.
  await composerOf(page).click();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("?");
  await expect(page.getByTestId("shortcut-overlay")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("shortcut-overlay")).toHaveCount(0);

  // Nonmodal: the chat stayed open through all that. Its own toggle still passes, and puts it away.
  await expect(bubble).toBeVisible();
  await bubble.getByLabel("Message the orchestrator").click();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await expect(page.getByTestId("companion")).toHaveCount(0);
  await expect(page.getByTestId("app-shell")).toBeVisible();
});

test("after a press on the companion's words, the page's approval keys answer nothing until the person is back", async ({
  page,
}) => {
  await openOverThread(page);
  await page.evaluate(() => {
    const mock = window.gramMock!;
    const record = window as unknown as { answered: string[] };
    record.answered = [];
    const respond = mock.respond.bind(mock);
    mock.respond = async (threadId, requestId, ...rest) => {
      record.answered.push(requestId);
      return respond(threadId, requestId, ...rest);
    };
    void mock.simulateRequest(
      "t-flaky" as never,
      {
        kind: "approval",
        id: "r-under",
        toolName: "Bash",
        displayName: "Bash",
        input: { command: "echo under the companion" },
        suggestions: [],
      } as never,
    );
  });
  const answered = () =>
    page.evaluate(() => (window as unknown as { answered: string[] }).answered);
  const card = page
    .getByTestId("app-shell")
    .getByTestId("approval-card")
    .filter({ hasText: "Prints text." });
  await expect(card).toBeVisible();
  const shownAt = Date.now();

  await page.getByTestId("companion-avatar").click();
  const bubble = page.getByTestId("companion-bubble");
  await bubble.getByTestId("companion-history").click({ position: { x: 4, y: 4 } });
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await expect.poll(() => Date.now() - shownAt, { intervals: [100] }).toBeGreaterThan(600);
  for (const key of ["1", "2", "3"]) await page.keyboard.press(key);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  expect(await answered()).toEqual([]);
  await expect(card).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(bubble).toHaveCount(0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("1");
  await expect.poll(async () => (await answered()).length).toBe(1);
});

test("Mod+Enter sends once and gives the keyboard back; a held Enter sends nothing more", async ({
  page,
}) => {
  const composer = await openOverThread(page);
  await recordSends(page);
  await page.getByTestId("companion-avatar").click();
  const bubble = page.getByTestId("companion-bubble");
  const input = bubble.getByLabel("Message the orchestrator");

  await input.fill("held key");
  await input.dispatchEvent("keydown", { key: "Enter", code: "Enter", repeat: true });
  await expect(input).toHaveValue("held key");
  expect(await sends(page)).toEqual([]);

  await input.fill("Ship it and go back");
  await input.press("ControlOrMeta+Enter");
  await expect(bubble).toHaveCount(0);
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("keep this draft");
  await expect.poll(() => sends(page)).toEqual(["Ship it and go back"]);

  await page.getByTestId("companion-avatar").click();
  await expect(input).toHaveValue("");
  await input.press("Enter");
  await input.press("ControlOrMeta+Enter");
  expect(await sends(page)).toEqual(["Ship it and go back"]);
});

test("a Mod+Enter send that fails after the chat closed comes back in the box on reopen, unsent", async ({
  page,
}) => {
  const composer = await openOverThread(page);
  await page.evaluate(() => {
    const mock = window.gramMock!;
    const record = window as unknown as { tries: string[] };
    record.tries = [];
    const refuse = async (text: string) => {
      record.tries.push(text);
      throw new Error("The connection dropped.");
    };
    mock.send = async (_threadId, input) => refuse(input.text);
    mock.steer = async (_threadId, input) => refuse(input.text);
  });
  const tries = () => page.evaluate(() => (window as unknown as { tries: string[] }).tries);
  await page.getByTestId("companion-avatar").click();
  const bubble = page.getByTestId("companion-bubble");
  const input = bubble.getByLabel("Message the orchestrator");
  await input.fill("Words worth keeping");
  await input.press("ControlOrMeta+Enter");
  await expect(bubble).toHaveCount(0);
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("keep this draft");
  await expect.poll(tries).toEqual(["Words worth keeping"]);

  await page.getByTestId("companion-avatar").click();
  await expect(input).toHaveValue("Words worth keeping");
  await expect(bubble.getByTestId("companion-say-note")).toContainText("The connection dropped.");
  expect(await tries()).toEqual(["Words worth keeping"]);
});

test("Escape while a send is still being accepted gives the keyboard back, and it goes once", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const composer = await openOverThread(page);
  await recordSends(page, true);
  await page.getByTestId("companion-avatar").click();
  const input = page.getByTestId("companion-bubble").getByLabel("Message the orchestrator");
  await input.fill("Slow to accept");
  await input.press("Enter");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("companion-bubble")).toHaveCount(0);
  await expect(composer).toBeFocused();

  expect(await sends(page)).toEqual(["Slow to accept"]);
  await page.evaluate(() => (window as unknown as { release: () => void }).release());
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { accepted: string[] }).accepted))
    .toEqual(["Slow to accept"]);
  expect(errors.filter((each) => each.includes("companion"))).toEqual([]);
  await page.getByTestId("companion-avatar").click();
  await expect(page.getByTestId("companion-bubble")).toBeVisible();
  expect(await sends(page)).toEqual(["Slow to accept"]);
  await expect(page.getByTestId("companion-bubble").getByTestId("companion-say-note")).toHaveCount(
    0,
  );
});

const turnOn = async (page: Page, name: string) => {
  await page.goto("/");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.getByTestId("companion-enter").click();
  const setup = page.getByTestId("companion-setup");
  await setup.getByTestId("companion-setup-new").click();
  await setup.getByTestId("companion-setup-name").fill(name);
  await setup.getByTestId("companion-setup-on").click();
  await expect(page.getByTestId("companion")).toHaveAttribute("data-companion-overlay", "true");
  return page.evaluate(
    async (wanted) =>
      (await window.gramMock!.listWorkspaces()).find((w) => w.workspace.name === wanted)!.workspace
        .id,
    name,
  );
};

const ask = (
  page: Page,
  workspace: string,
  question: string,
  options = ["Ship", "Hold"],
  context?: string,
) =>
  page.evaluate(
    ([id, words, labels, more]) =>
      window.gramMock!.simulateAskUser(id as never, {
        question: words,
        ...(more === undefined ? {} : { context: more }),
        options: labels.map((label) => ({ label })),
      }),
    [workspace, question, options, context] as const,
  );

const openAsk = async (page: Page, words: string) => {
  const more = page.getByTestId("companion-ask-more");
  if ((await more.count()) > 0 && (await more.getAttribute("aria-expanded")) !== "true")
    await more.click();
  await page.getByTestId("companion-ask").filter({ hasText: words }).first().click();
};

const total = async (page: Page) =>
  Number(
    /of (\d+)/u.exec(
      (await page.getByTestId("companion-decide-position").textContent()) ?? "",
    )?.[1],
  );

test("once the last decision is settled elsewhere, a later one waits in the chat and never opens over it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const workspace = await turnOn(page, "Decide elsewhere");
  await page.evaluate(async () => {
    for (const id of ["t-question", "t-plan", "t-flaky"])
      await window.gramMock!.closeThread(id as never);
  });
  await page.getByTestId("companion-avatar").click();
  await expect(page.getByTestId("companion-bubble")).toBeVisible();
  await expect(page.getByTestId("companion-ask")).toHaveCount(0);
  const first = await ask(page, workspace, "Settled elsewhere?");
  await openAsk(page, "Settled elsewhere?");
  const decide = page.getByTestId("companion-decide");
  await expect(decide).toBeVisible();
  await page.evaluate(
    ([id, question]) => window.gramMock!.simulateCloseQuestion(id as never, question, "Ship"),
    [workspace, first] as const,
  );
  const bubble = page.getByTestId("companion-bubble");
  await expect(bubble).toBeVisible();
  await bubble.getByLabel("Message the orchestrator").fill("Half a thought");

  await ask(page, workspace, "Came later?");
  await expect(
    bubble.getByTestId("companion-ask").filter({ hasText: "Came later?" }),
  ).toBeVisible();
  await expect(decide).toHaveCount(0);
  await expect(bubble.getByLabel("Message the orchestrator")).toHaveValue("Half a thought");
});

test("a decision opens on its heading, keeps its place as asks arrive, and Escape answers nothing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const workspace = await turnOn(page, "Decide layer");
  await page.evaluate(() => {
    const mock = window.gramMock!;
    const record = window as unknown as { answers: string[] };
    record.answers = [];
    const answerQuestion = mock.answerQuestion.bind(mock);
    mock.answerQuestion = (input) => {
      record.answers.push(input.question);
      return answerQuestion(input);
    };
  });
  await ask(page, workspace, "First question?");
  await ask(page, workspace, "Second question?");

  await page.getByTestId("companion-avatar").click();
  await openAsk(page, "Second question?");
  const decide = page.getByTestId("companion-decide");
  const title = decide.getByTestId("companion-decide-title");
  await expect(title).toBeFocused();
  const shown = await title.textContent();
  const asked = await total(page);
  expect(asked).toBeGreaterThanOrEqual(2);

  for (const [index, more] of ["Third question?", "Fourth question?"].entries()) {
    await ask(page, workspace, more);
    await expect.poll(() => total(page)).toBe(asked + index + 1);
    await expect(title).toHaveText(shown!);
    await expect(title).toBeFocused();
  }

  await page.keyboard.press("Tab");
  expect(
    await page.evaluate(() => {
      const active = document.activeElement;
      return (
        active?.closest(".companion-decide-body") !== null &&
        active?.getAttribute("data-testid") !== "companion-decide-title"
      );
    }),
  ).toBe(true);

  await page.keyboard.press("Escape");
  await expect(decide).toHaveCount(0);
  await expect(
    page.getByTestId("companion-bubble").getByLabel("Message the orchestrator"),
  ).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { answers: string[] }).answers)).toEqual(
    [],
  );

  await openAsk(page, "Fourth question?");
  await expect(title).toBeFocused();
  const before = await title.textContent();
  await decide.getByRole("button", { name: "Ship" }).click();
  await expect(title).not.toHaveText(before!);
  await expect(title).toBeFocused();
});

test("at 1024 × 640 with larger text, the chat and a long decision fit and the page stays reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 640 });
  const workspace = await turnOn(page, "Small screen");
  await page.addStyleTag({ content: "html { font-size: 125%; }" });
  await ask(
    page,
    workspace,
    `Which of these should run first? ${"A long question that wraps over lines. ".repeat(5)}`,
    ["Run the migration before the deploy", "Deploy first, migrate after", "Hold both"],
    "Context that runs on. ".repeat(30),
  );

  const inView = async (testId: string) => {
    const box = (await page.getByTestId(testId).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1024);
    expect(box.y + box.height).toBeLessThanOrEqual(640);
    return box;
  };

  await page.getByTestId("companion-avatar").click();
  const chat = await inView("companion-bubble");
  expect(chat.width).toBeLessThan(1024 / 2);
  const more = page.getByTestId("companion-ask-more");
  if ((await more.count()) > 0) expect((await sizeOf(more)).height).toBeGreaterThanOrEqual(28);
  await openAsk(page, "Which of these");
  await inView("companion-decide");
  await expect(page.getByTestId("companion-decide-title")).toBeFocused();
  await expect(page.getByTestId("companion-decide-title")).toContainText("Which of these");
  for (const option of await page.getByTestId("companion-decide-option").all())
    expect((await sizeOf(option)).height).toBeGreaterThanOrEqual(28);

  // Away from the companion, the page is what a click lands on.
  const free = await page.evaluate(() => {
    const at = document.elementFromPoint(40, 600);
    return at !== null && at.closest("[data-companion-overlay]") === null;
  });
  expect(free).toBe(true);
});

test("over the page, a live private screen costs no pictures until watched, and none again once folded", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.evaluate(() => {
    const mock = window.gramMock!;
    const record = window as unknown as { feeds: { frames: boolean; open: boolean }[] };
    record.feeds = [];
    const feed = mock.computerViewFeed.bind(mock);
    mock.computerViewFeed = (signal, frames = true) => {
      const entry = { frames, open: true };
      record.feeds.push(entry);
      signal.addEventListener("abort", () => {
        entry.open = false;
      });
      return feed(signal, frames);
    };
    mock.simulateComputerScreen({ threadId: "t-flaky" as never, action: "Clicked at 300, 200" });
  });
  const open = () =>
    page.evaluate(() =>
      (window as unknown as { feeds: { frames: boolean; open: boolean }[] }).feeds
        .filter((each) => each.open)
        .map((each) => (each.frames ? "frames" : "status"))
        .toSorted(),
    );

  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByTestId("companion-avatar").click();
  const chip = page.getByTestId("companion-side-chip");
  await expect(chip).toHaveAccessibleName("Watch screen · live");
  await expect.poll(open).not.toContain("frames");

  await chip.click();
  const side = page.getByTestId("companion-side");
  await expect(side.getByTestId("companion-side-frame")).toHaveAttribute("src", /^data:image/);
  await expect.poll(open).toContain("frames");
  expect((await open()).filter((each) => each === "frames")).toHaveLength(1);

  await side.getByRole("button", { name: "Minimise" }).click();
  await expect(side).toHaveCount(0);
  await expect.poll(open).not.toContain("frames");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("companion-bubble")).toHaveCount(0);
  await expect.poll(open).not.toContain("frames");
});
