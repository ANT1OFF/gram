import { expect, test, type Page } from "@playwright/test";

import { frames, steady } from "./settled";

// A turn handing over between streamed text and tool calls: text, a call, thinking, another call,
// text, three calls at once, an edit. What the reply has shown must stay the same DOM node for as
// long as the turn runs. A node replaced by one that looks alike at the same size flickers too, so
// boxes and layout shifts don't tell: this holds on to the nodes themselves, frame by frame.

type Agent = "claude" | "codex";

interface Handover {
  /** What was on screen, and wasn't the same node or was hidden a frame later, by the step under way. */
  readonly lost: readonly string[];
  /** Every kind of thing the reply showed, so a stream that drew nothing can't pass. */
  readonly kinds: readonly string[];
}

const stream = (page: Page, threadId: string, agent: Agent): Promise<Handover> =>
  page.evaluate(
    async ({ id, by }) => {
      const mock = window.gramMock!;
      const messageId = `handover-${by}`;
      const turnId = `turn-${by}`;
      const send = (...chunks: object[]) =>
        mock.simulateChunks(id as never, messageId as never, chunks as never);
      const lost: string[] = [];
      const kinds = new Set<string>();
      let step = "start";
      let shown: { element: Element; says: string }[] = [];
      // The live "Thinking…" note is left out: it is there only while the model thinks.
      const PARTS =
        'p, li, pre, table, [data-testid="tool-card"], [data-testid="tool-group"], [data-testid="file-edit"]';
      const look = () => {
        for (const { element, says } of shown)
          if (!element.isConnected || !element.checkVisibility()) lost.push(`${step}: ${says}`);
        const reply = document.querySelector(`[data-message-id="${messageId}"]`);
        shown = [...(reply?.querySelectorAll(PARTS) ?? [])]
          .filter((element) => element.checkVisibility())
          .map((element) => {
            const kind = element.getAttribute("data-testid") ?? element.tagName.toLowerCase();
            kinds.add(kind);
            return { element, says: `${kind} "${(element.textContent ?? "").slice(0, 40)}"` };
          });
      };
      const frame = async (count = 1) => {
        for (let i = 0; i < count; i++) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          look();
        }
      };
      const say = async (part: string, text: string) => {
        step = `text ${part}`;
        send({ type: "text-start", id: part });
        for (let i = 0; i < text.length; i += 6) {
          send({ type: "text-delta", id: part, delta: text.slice(i, i + 6) });
          await frame();
        }
        send({ type: "text-end", id: part });
      };
      const think = async (part: string) => {
        step = `thinking ${part}`;
        send({ type: "reasoning-start", id: part });
        send({ type: "reasoning-delta", id: part, delta: "Consider the drain." });
        await frame(4);
        send({ type: "reasoning-end", id: part });
      };
      const tool = { providerExecuted: true, ...(by === "codex" ? { dynamic: true } : {}) };
      const call = async (toolCallId: string, toolName: string, input: object) => {
        step = `${toolName} ${toolCallId} starts`;
        send({ type: "tool-input-start", toolCallId, toolName, ...tool });
        // Claude streams a call's input; Codex sends it whole.
        const json = by === "claude" ? JSON.stringify(input) : "";
        for (let i = 0; i < json.length; i += 12) {
          send({ type: "tool-input-delta", toolCallId, inputTextDelta: json.slice(i, i + 12) });
          await frame();
        }
        send({ type: "tool-input-available", toolCallId, toolName, input, ...tool });
        await frame(2);
      };
      const done = async (toolCallId: string) => {
        step = `${toolCallId} ends`;
        // Codex streams a command's output before it is over.
        if (by === "codex") {
          const part = { type: "tool-output-available", toolCallId, output: "li", ...tool };
          send({ ...part, preliminary: true });
          await frame(2);
        }
        send({ type: "tool-output-available", toolCallId, output: "line", ...tool });
        await frame(2);
      };
      const next = () => send({ type: "finish-step" }, { type: "start-step" });

      const createdAt = Date.now();
      mock.simulateMessage(
        id as never,
        {
          id: `ask-${by}`,
          role: "user",
          metadata: { createdAt, turnId },
          parts: [{ type: "text", text: "Fix the retry." }],
        } as never,
      );
      mock.simulateStatus(id as never, "running", "Thinking");
      const messageMetadata = { createdAt, agent: by, turnId };
      send({ type: "start", messageId, messageMetadata }, { type: "start-step" });
      await think("r0");
      await say(
        "t0",
        "Here is what I found:\n\n- the retry races\n- the drain never waits\n\nReading.",
      );
      await call("a", "Read", { file_path: "/repo/src/queue/retry.ts" });
      await done("a");
      next();
      await think("r1");
      await call("b", "Bash", { command: "bun run test", description: "Run the tests" });
      await done("b");
      next();
      await say("t1", "The test fails. Checking three files at once.");
      await call("c", "Read", { file_path: "/repo/src/a.ts" });
      await call("d", "Grep", { pattern: "drain", path: "/repo/src" });
      await call("e", "Read", { file_path: "/repo/src/b.ts" });
      await done("d");
      await done("c");
      await done("e");
      next();
      await say("t2", "Found it, fixing now.");
      const edit = { old_string: "a", new_string: "b" };
      await call("f", "Edit", { file_path: "/repo/src/queue/retry.ts", ...edit });
      await done("f");
      next();
      await call("g", "Bash", { command: "bun run test" });
      await done("g");
      next();
      await call("h", "mcp__gram__list_threads", {});
      await done("h");
      next();
      await say("t3", "All green.");
      await frame(3);
      return { lost: [...new Set(lost)], kinds: [...kinds].toSorted() };
    },
    { id: threadId, by: agent },
  );

const settle = async (page: Page, path: string) => {
  await page.goto(path);
  await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
  await frames(page, 10);
};

for (const agent of ["claude", "codex"] as const) {
  test(`a running ${agent} turn keeps every text and tool row it has shown, and folds once at its end`, async ({
    page,
  }) => {
    await settle(page, "/t/t-deps");
    const { lost, kinds } = await stream(page, "t-deps", agent);
    expect(lost).toEqual([]);
    expect(kinds).toEqual(["file-edit", "li", "p", "tool-card"]);

    const row = page.getByTestId("turn-fold").last();
    await expect(row).toHaveAttribute("data-state", "running");
    await expect(row).toHaveAttribute("aria-expanded", "true");
    await page.evaluate((by) => {
      const at = Date.now();
      const mock = window.gramMock!;
      const finish = {
        type: "finish",
        messageMetadata: { turnEnd: { at, reason: "completed" } },
      };
      mock.simulateChunks("t-deps" as never, `handover-${by}` as never, [finish] as never);
      mock.simulateStatus("t-deps" as never, "idle");
    }, agent);
    await expect(row).toHaveAttribute("data-state", "worked");
    await expect(row).toHaveAttribute("aria-expanded", "false");
    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByText("All green.")).toBeVisible();
    await expect(transcript.getByText("The test fails.")).toBeHidden();
  });
}

test("an orchestrator's running turn keeps every text and tool row it has shown", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForFunction(() => window.gramMock !== undefined);
  const made = await page.evaluate(() => window.gramMock!.simulateQuietBusy());
  await page.evaluate((id) => {
    history.pushState({}, "", `/t/${id}`);
    dispatchEvent(new PopStateEvent("popstate"));
  }, made.orchestratorThreadId);
  await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
  // Its clean conversation holds the running turn back; the activity shows it as it happens.
  await page.getByTestId("show-activity").first().click();
  await frames(page, 10);
  const { lost, kinds } = await stream(page, made.orchestratorThreadId, "claude");
  expect(lost).toEqual([]);
  expect(kinds).toEqual(["file-edit", "li", "p", "tool-card"]);
});

test("a turn that ends while the reader has scrolled up into it stays as it is until they are back", async ({
  page,
}) => {
  await settle(page, "/t/t-deps");
  const send = (chunks: object[]) =>
    page.evaluate((sent) => {
      window.gramMock!.simulateChunks("t-deps" as never, "long" as never, sent as never);
    }, chunks);
  await page.evaluate(() => {
    const createdAt = Date.now();
    const parts = [{ type: "text", text: "Go through all of them." }];
    const metadata = { createdAt, turnId: "turn-long" };
    const ask = { id: "ask-long", role: "user", metadata, parts };
    window.gramMock!.simulateMessage("t-deps" as never, ask as never);
    window.gramMock!.simulateStatus("t-deps" as never, "running", "Thinking");
  });
  const messageMetadata = { createdAt: Date.now(), agent: "claude", turnId: "turn-long" };
  await send([{ type: "start", messageId: "long", messageMetadata }]);
  for (let step = 0; step < 30; step++) {
    const call = { toolCallId: `call-${step}`, toolName: "Bash", providerExecuted: true };
    await send([
      { type: "start-step" },
      { type: "text-start", id: `t${step}` },
      { type: "text-delta", id: `t${step}`, delta: `Checking file ${step}.` },
      { type: "text-end", id: `t${step}` },
      { type: "tool-input-start", ...call },
      { type: "tool-input-available", ...call, input: { command: `check ${step}` } },
      { type: "tool-output-available", ...call, output: "ok" },
      { type: "finish-step" },
    ]);
  }
  const transcript = page.getByTestId("transcript");
  await expect(transcript.getByText("Checking file 29.")).toBeInViewport();
  const read = transcript.getByText("Checking file 15.");
  await transcript.hover();
  await expect(async () => {
    await page.mouse.wheel(0, -200);
    await expect(read).toBeInViewport({ timeout: 100 });
  }).toPass();
  await steady(read, 10);
  const at = await read.boundingBox();

  const turnEnd = { at: Date.now(), reason: "completed" };
  await send([
    { type: "start-step" },
    { type: "text-start", id: "end" },
    { type: "text-delta", id: "end", delta: "All checked." },
    { type: "text-end", id: "end" },
    { type: "finish", messageMetadata: { turnEnd } },
  ]);
  await page.evaluate(() => window.gramMock!.simulateStatus("t-deps" as never, "idle"));
  await frames(page, 10);
  expect((await read.boundingBox())?.y).toBeCloseTo(at!.y, 0);

  await page.getByRole("button", { name: "Jump to latest" }).click();
  await expect(transcript.getByText("All checked.")).toBeInViewport();
  await expect(read).toBeHidden();
  await expect(page.getByTestId("turn-fold").last()).toHaveAttribute("aria-expanded", "false");
});

test("the chat follows on once an approval at its end is answered, and folds as the turn ends", async ({
  page,
}) => {
  await page.goto("/t/t-flaky");
  const allow = page.getByTestId("approval-allow");
  await expect(allow).toBeInViewport({ timeout: 20_000 });
  await steady(allow, 5);
  // Pressed where it is: a driver's click may scroll to the button first, as a reader would.
  await allow.evaluate((button: HTMLElement) => button.click());
  const row = page.getByTestId("turn-fold");
  await expect(row).toHaveAttribute("data-state", "worked", { timeout: 30_000 });
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByTestId("transcript").getByText("Done. Summary:")).toBeInViewport();
});

test("a message queued under a chat at its end leaves the chat at its end", async ({ page }) => {
  await page.goto("/t/t-flaky");
  const allow = page.getByTestId("approval-allow");
  await expect(allow).toBeInViewport({ timeout: 20_000 });
  await steady(allow, 5);
  // Its row over the composer takes room from the chat's view.
  await page.evaluate(() =>
    window.gramMock!.send("t-flaky" as never, { text: "And check the docs" }),
  );
  await expect(page.getByTestId("app-shell").getByText("And check the docs")).toBeVisible();
  await frames(page, 5);
  const short = await page
    .getByTestId("transcript")
    .evaluate((list) => list.scrollHeight - list.scrollTop - list.clientHeight);
  expect(short).toBeLessThanOrEqual(1);
});
