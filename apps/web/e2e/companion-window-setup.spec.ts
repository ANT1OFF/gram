import { expect, test, type Page } from "@playwright/test";

// The desktop app's companion window, with a stand-in for the shell's bridge: its root takes the
// setup the shell carries before it holds any key from any app or sends, and holds them again when
// the app's window changes them later. No real shell, keys or desktop input.

const standIn = (page: Page) =>
  page.addInitScript(() => {
    const record = window as unknown as {
      held: unknown[];
      pinged: unknown[];
      deliver?: (entry: { key: string; value: string }) => void;
      carry?: (entries: { key: string; value: string }[]) => void;
    };
    record.held = [];
    record.pinged = [];
    const latest = new Promise<{ key: string; value: string }[]>((resolve) => {
      record.carry = resolve;
    });
    Object.assign(window, {
      gram: {
        platform: "win32",
        getPathForFile: () => "",
        notify: (note: unknown) => record.pinged.push(note),
        companion: {
          isWindow: true,
          open: () => Promise.resolve(),
          close: () => Promise.resolve(),
          fit: () => Promise.resolve(),
          moveBy: () => Promise.resolve(),
          placement: () => Promise.resolve("top-right"),
          onClosed: () => () => undefined,
          dismiss: () => undefined,
          onCommand: () => () => undefined,
          shareSetup: () => undefined,
          onSetup: (callback: (entry: { key: string; value: string }) => void) => {
            record.deliver = callback;
            return () => undefined;
          },
          latestSetup: () => latest,
          setGlobalKeys: (keys: unknown) => {
            record.held.push(keys);
            return Promise.resolve({ kind: "registered", failed: [] });
          },
        },
      },
    });
  });

const held = (page: Page) => page.evaluate(() => (window as unknown as { held: unknown[] }).held);

const setupWith = (page: Page, change: { summon: string; talk: string; pings: boolean }) =>
  page.evaluate((wanted) => {
    const kept = JSON.parse(localStorage.getItem("gram.companion") ?? '{"state":{},"version":2}');
    return JSON.stringify({
      ...kept,
      state: {
        ...kept.state,
        pings: wanted.pings,
        globalKeys: { summon: wanted.summon, talk: wanted.talk },
      },
    });
  }, change);

test("the companion's window waits for the carried setup before it holds keys or sends, and follows later changes", async ({
  page,
}) => {
  await standIn(page);
  await page.setViewportSize({ width: 420, height: 640 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("companion")).toHaveAttribute("data-windowed", "true");
  await expect(page.getByTestId("app-shell")).toHaveCount(0);

  await page.getByTestId("companion-avatar").click();
  const input = page.getByTestId("companion-bubble").getByLabel("Message the orchestrator");
  await input.fill("Not before the setup is in");
  const blocked = page
    .getByTestId("companion-bubble")
    .getByRole("button", { name: "Send", exact: true, includeHidden: true });
  await expect(blocked).toBeDisabled();
  await expect(blocked).toBeHidden();
  await input.press("Enter");
  await expect(input).toHaveValue("Not before the setup is in");
  expect(await held(page)).toEqual([]);

  const carried = await setupWith(page, { summon: "", talk: "Control+Alt+V", pings: false });
  await page.evaluate(
    (value) =>
      (window as unknown as { carry: (entries: { key: string; value: string }[]) => void }).carry([
        { key: "gram.companion", value },
      ]),
    carried,
  );
  await expect.poll(() => held(page)).toEqual([{ talk: "Control+Alt+V" }]);
  await expect(
    page.getByTestId("companion-bubble").getByRole("button", { name: "Send" }),
  ).toBeEnabled();
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem("gram.companion")!).state.pings),
  ).toBe(false);

  const later = await setupWith(page, {
    summon: "Control+Alt+Space",
    talk: "Control+Alt+T",
    pings: false,
  });
  await page.evaluate(
    (value) =>
      (window as unknown as { deliver: (entry: { key: string; value: string }) => void }).deliver({
        key: "gram.companion",
        value,
      }),
    later,
  );
  await expect
    .poll(() => held(page))
    .toEqual([{ talk: "Control+Alt+V" }, { summon: "Control+Alt+Space", talk: "Control+Alt+T" }]);
  expect(await page.evaluate(() => (window as unknown as { pinged: unknown[] }).pinged)).toEqual(
    [],
  );
});
