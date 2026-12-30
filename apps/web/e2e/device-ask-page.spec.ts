import { expect, test } from "@playwright/test";

import {
  ASK_ARM_MS,
  askAnswerOf,
  askPage,
} from "../../../packages/shell/src/modules/device/ask-page";

// The lent machine's ask window, drawn in a real browser: its content as text only, and an allow
// that takes a pointer click on content that has been on screen a full second.

const colors = {
  background: "#ffffff",
  foreground: "#111111",
  muted: "#666666",
  border: "#cccccc",
  accent: "#2255ff",
  onAccent: "#ffffff",
  fill: "#f5f5f5",
  edge: "#aa5500",
  warning: "#aa5500",
};

const view = (command: string) => ({
  heading: "Run a command",
  kind: "exec",
  server: "https://gram.example.com",
  folderPath: "/home/ada/code/app",
  grantLine: "You wrote to this thread from this computer at 14:02.",
  says: [
    {
      label: "Thread",
      display: {
        pieces: [{ kind: "text", text: '<img src=x onerror="document.title=1">' }],
        hidden: false,
        nonAscii: false,
      },
    },
  ],
  target: {
    pieces: [
      { kind: "text", text: command },
      { kind: "escape", text: "\\u202e" },
      { kind: "newline" },
    ],
    hidden: true,
    nonAscii: false,
  },
  targetLabel: "The command, as it will run",
  facts: ["Runs npm", "Runs code from this folder (npm)"],
  notable: ["Runs code from this folder (npm)"],
  warnings: ["This has characters you can't see, drawn as codes."],
  allowLabel: "Run once",
  refuseLabel: "Don't run",
});

const answers = (titles: ReadonlyArray<string>) =>
  titles
    .map(askAnswerOf)
    .filter((answer) => answer !== undefined)
    .map((answer) => answer.answer);

test.describe("the ask window's page", () => {
  test.beforeEach(async ({ page }) => {
    await page.setContent(askPage(colors));
  });

  test("draws everything as text, and allows only a pointer click after a full second", async ({
    page,
  }) => {
    const titles: Array<string> = [];
    await page.exposeFunction("seen", (title: string) => titles.push(title));
    await page.evaluate(() => {
      new MutationObserver(() =>
        (window as unknown as { seen: (t: string) => void }).seen(document.title),
      ).observe(document.querySelector("title")!, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    });
    await page.evaluate(
      (shown) =>
        (window as unknown as { showAsk: (id: string, v: unknown) => void }).showAsk(
          "show-aaaaaaaa",
          shown,
        ),
      view("npm test"),
    );
    await expect(page.locator("#says img")).toHaveCount(0);
    await expect(page.locator("#says")).toContainText('<img src=x onerror="document.title=1">');
    await expect(page.locator("#target .esc")).toHaveText("\\u202e");
    const allow = page.locator("#allow");
    await expect(allow).toBeDisabled();
    // Too soon, and a script's click: neither of them allows.
    await allow.click({ force: true });
    await page.evaluate(() => (document.getElementById("allow") as HTMLButtonElement).click());
    // Armed: the button comes on once the ask has been up for ASK_ARM_MS.
    await expect(allow).toBeEnabled();
    await page.evaluate(() => (document.getElementById("allow") as HTMLButtonElement).click());
    expect(answers(titles)).toEqual([]);
    // A pointer that hasn't moved since the ask came up: its clicks count for nothing.
    const box = (await allow.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.evaluate(
      (shown) =>
        (window as unknown as { showAsk: (id: string, v: unknown) => void }).showAsk(
          "show-cccccccc",
          shown,
        ),
      view("npm test"),
    );
    // A new ask arms afresh: off at once, on again once it has been up for ASK_ARM_MS.
    await expect(allow).toBeDisabled();
    await expect(allow).toBeEnabled();
    for (let click = 0; click < 3; click += 1) {
      await page.mouse.down();
      await page.mouse.up();
    }
    expect(answers(titles)).toEqual([]);
    // Moved, then pressed on Allow: that is the person's click.
    await page.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2 + 1);
    await page.mouse.down();
    await page.mouse.up();
    await expect.poll(() => answers(titles)).toEqual(["allow"]);
    expect(askAnswerOf(await page.title())?.show).toBe("show-cccccccc");
  });

  test("takes a key on Allow only pressed anew after its second, and Tab reaches it all along", async ({
    page,
  }) => {
    const shown = () => page.title().then(askAnswerOf);
    await page.evaluate(
      (drawn) =>
        (window as unknown as { showAsk: (id: string, v: unknown) => void }).showAsk(
          "show-ffffffff",
          drawn,
        ),
      view("npm test"),
    );
    const allow = page.locator("#allow");
    await page.evaluate(() => (window as unknown as { focusAsk: () => void }).focusAsk());
    for (let tab = 0; tab < 3; tab += 1) await page.keyboard.press("Tab");
    await expect(allow).toBeFocused();
    await expect(allow).toBeDisabled();
    // Held down from before the second is over: it repeats, and none of that counts.
    await page.keyboard.down("Enter");
    await expect(allow).toBeEnabled();
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await allow.evaluate((button) =>
      button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(await shown()).toBeUndefined();
    await page.keyboard.press("Enter");
    expect(await shown()).toEqual({ show: "show-ffffffff", answer: "allow" });
  });

  test("allows nothing until all of it has been in sight, and says so beside the buttons", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 380, height: 220 });
    const long = Array.from({ length: 30 }, (_, line) => `echo ${line}`).join("\n");
    await page.evaluate(
      (shown) =>
        (window as unknown as { showAsk: (id: string, v: unknown) => void }).showAsk(
          "show-eeeeeeee",
          shown,
        ),
      view(long),
    );
    const allow = page.locator("#allow");
    const hint = page.locator("#more");
    await expect(hint).toBeInViewport({ ratio: 1 });
    const end = (id: string) =>
      page.locator(id).evaluate((box) => {
        box.scrollTop = box.scrollHeight;
      });
    await end("#content");
    await expect(allow).toBeDisabled();
    await end("#target");
    await expect(hint).toBeHidden();
    await expect(allow).toBeEnabled();
    // At another size other lines are out of sight, so what was read before doesn't count.
    await page.locator("#content").evaluate((box) => {
      box.scrollTop = 0;
    });
    await expect(allow).toBeEnabled();
    await page.setViewportSize({ width: 380, height: 260 });
    await expect(hint).toBeVisible();
    await expect(allow).toBeDisabled();
  });

  test("draws what the server says on one line a piece", async ({ page }) => {
    const shown = {
      ...view("ls"),
      says: [
        {
          label: "Thread",
          display: {
            pieces: [
              { kind: "text", text: "Fix" },
              { kind: "newline" },
              { kind: "text", text: "Server  evil" },
            ],
            hidden: false,
            nonAscii: false,
          },
        },
      ],
    };
    await page.evaluate(
      (drawn) =>
        (window as unknown as { showAsk: (id: string, v: unknown) => void }).showAsk(
          "show-dddddddd",
          drawn,
        ),
      shown,
    );
    await expect(page.locator("#says .nl")).toHaveText("\u21b5");
    await expect(page.locator("#says br")).toHaveCount(0);
  });

  test("starts the second again for new content, and keeps a withdrawn ask until dismissed", async ({
    page,
  }) => {
    const show = (id: string, command: string) =>
      page.evaluate(
        ([showId, shown]) =>
          (window as unknown as { showAsk: (id: string, v: unknown) => void }).showAsk(
            showId,
            shown,
          ),
        [id, view(command)] as const,
      );
    // The arming second runs on the installed clock: the new content's own second, not the first's.
    await page.clock.install();
    await show("show-aaaaaaaa", "npm test");
    await page.clock.runFor(ASK_ARM_MS - 300);
    await show("show-bbbbbbbb", "make");
    await page.clock.runFor(500);
    await expect(page.locator("#allow")).toBeDisabled();
    await page.evaluate(() =>
      (window as unknown as { withdrawAsk: (id: string, why: string) => void }).withdrawAsk(
        "show-bbbbbbbb",
        "Withdrawn",
      ),
    );
    await expect(page.locator("#status")).toHaveText("Withdrawn");
    await expect(page.locator("#allow")).toBeHidden();
    await expect(page.locator("#dismiss")).toBeVisible();
    await page.locator("#dismiss").click();
    expect(askAnswerOf(await page.title())).toEqual({ show: "show-bbbbbbbb", answer: "dismiss" });
  });
});
