import type { CompanionSurroundings } from "@gram/contracts/desktop-bridge";
import { expect, test, type Page } from "@playwright/test";

// Verifies companion Priority 4 & revisit behavior: keyed unread results across two workspaces,
// selective clearing, existing Peek reachability with keyboard support, preserved next composer
// target, single Show activity, approval priority, alert deduplication, and quiet/sharing
// protection for hover excerpts and opt-in speech.

const MOCK_SETTINGS_KEY = "gram.mock.settings";

const createTwoWorkspaces = async (page: Page) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  const setup = page.getByTestId("companion-setup");
  for (const [index, name] of ["Alpha ws", "Beta ws"].entries()) {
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
  const alphaId = (await choice("Alpha ws").getAttribute("data-workspace-id"))!;
  const betaId = (await choice("Beta ws").getAttribute("data-workspace-id"))!;
  const alphaOrch = (await choice("Alpha ws").getAttribute("data-orchestrator-id"))!;
  const betaOrch = (await choice("Beta ws").getAttribute("data-orchestrator-id"))!;
  await page.keyboard.press("Escape");

  // Select Alpha ws as the active send target, then close the companion.
  await avatar.click();
  const bubble = page.getByTestId("companion-bubble");
  await expect(bubble).toBeVisible();
  await bubble.getByTestId("companion-send-to").selectOption(alphaId);
  await expect(bubble).toHaveAttribute("data-thread-id", alphaOrch);
  await page.keyboard.press("Escape");
  await expect(bubble).toHaveCount(0);

  // Close pre-seeded standalone threads so the test starts from a clean zero-ask baseline.
  await page.evaluate(async () => {
    const mock = window.gramMock!;
    for (const summary of mock.world.threads()) {
      if (summary.thread.workspaceId === undefined) await mock.closeThread(summary.thread.id);
    }
  });
  await expect(page.getByTestId("companion-count")).toHaveCount(0);

  return { avatar, alphaId, betaId, alphaOrch, betaOrch };
};

test("two workspaces keep unread results keyed, clear only what was read, stay keyboard-reachable in Peek, preserve next target and keep one Show activity", async ({
  page,
}) => {
  const { avatar, alphaId, betaId, alphaOrch, betaOrch } = await createTwoWorkspaces(page);
  // Over the page, focus is wherever the page last had it; arrivals must leave it there.
  await page.evaluate(() => document.activeElement?.setAttribute("data-focus-before", ""));

  await page.evaluate(
    ([tA, tB]) => {
      const mock = window.gramMock!;
      const record = window as unknown as { sends: string[] };
      record.sends = [];
      const send = mock.send.bind(mock);
      mock.send = (threadId, input) => {
        record.sends.push(`${threadId}: ${input.text}`);
        return send(threadId, input);
      };
      mock.simulateMessage(
        tA as never,
        {
          id: "u-alpha-1",
          role: "user",
          parts: [{ type: "text", text: "Check Alpha status" }],
        } as never,
      );
      mock.simulateMessage(
        tA as never,
        {
          id: "m-shared-id",
          role: "assistant",
          parts: [{ type: "text", text: "Alpha checks are green." }],
        } as never,
      );
      mock.simulateMessage(
        tB as never,
        {
          id: "u-beta-1",
          role: "user",
          parts: [{ type: "text", text: "Check Beta status" }],
        } as never,
      );
      mock.simulateMessage(
        tB as never,
        {
          id: "m-shared-id",
          role: "assistant",
          parts: [{ type: "text", text: "Beta release notes are ready." }],
        } as never,
      );
    },
    [alphaOrch, betaOrch] as const,
  );

  // Ordinary completions: neutral count, clear accessible name, no urgent drop, no focus steal.
  const count = page.getByTestId("companion-count");
  await expect(count).toHaveText("2");
  await expect(count).toHaveAttribute("data-tone", "unseen");
  await expect(page.getByTestId("companion-drop")).toHaveCount(0);
  await expect(avatar).toHaveAccessibleName(/2 replies ready.*Open the companion/u);
  const focusKept = await page.evaluate(() => {
    const active = document.activeElement;
    return (
      active?.hasAttribute("data-focus-before") === true &&
      active.closest("[data-companion-overlay]") === null
    );
  });
  expect(focusKept).toBe(true);

  // Open companion via keyboard on Alpha ws: clears ONLY Alpha's reply, keeping Beta's unread.
  await avatar.focus();
  await page.keyboard.press("Enter");
  const bubble = page.getByTestId("companion-bubble");
  await expect(bubble).toBeVisible();
  await expect(bubble).toHaveAttribute("data-thread-id", alphaOrch);
  await expect(bubble.getByTestId("companion-history")).toContainText("Alpha checks are green.");
  await expect(count).toHaveText("1");
  await expect(count).toHaveAttribute("data-tone", "unseen");
  await expect(avatar).toHaveAccessibleName(/1 reply ready.*Close the companion/u);

  // One Show activity control at most.
  expect(await bubble.getByRole("button", { name: "Show activity" }).count()).toBeLessThanOrEqual(
    1,
  );

  // Reach Beta's unread result via existing Peek using keyboard only.
  const topline = bubble.getByTestId("companion-topline");
  await expect(topline).toBeVisible();
  await expect(topline).toHaveAccessibleName(/1 reply ready/u);
  await topline.focus();
  await page.keyboard.press("Enter");
  const peek = bubble.getByTestId("companion-peek");
  await expect(peek).toBeVisible();
  const unreadItem = peek.getByTestId("companion-unread-item");
  await expect(unreadItem).toHaveCount(1);
  await expect(unreadItem).toContainText("Beta ws");
  await expect(unreadItem).toContainText("Beta release notes are ready.");

  // Escape closes Peek first and returns focus to topline without closing the bubble.
  await page.keyboard.press("Escape");
  await expect(peek).toHaveCount(0);
  await expect(bubble).toBeVisible();
  await expect(topline).toBeFocused();

  // Reopen Peek and activate Beta's unread item by keyboard -> opens source reply sheet.
  await page.keyboard.press("Enter");
  await expect(peek).toBeVisible();
  await unreadItem.focus();
  await page.keyboard.press("Enter");

  const sheet = page.getByTestId("companion-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveAttribute("data-kind", "reply");
  await expect(sheet).toHaveAttribute("data-thread-id", betaOrch);
  await expect(sheet.getByTestId("companion-sheet-workspace")).toHaveText("Beta ws");
  await expect(sheet.getByTestId("companion-reply-sheet")).toContainText(
    "Beta release notes are ready.",
  );
  // Beta's unread item is now cleared.
  await expect(count).toHaveCount(0);

  // Back to chat preserves Alpha ws as the next composer target.
  await page.keyboard.press("Escape");
  await expect(bubble).toBeVisible();
  await expect(bubble).toHaveAttribute("data-thread-id", alphaOrch);
  const input = bubble.getByLabel("Message the orchestrator");
  await input.fill("Follow up for Alpha");
  await input.press("Enter");
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { sends: string[] }).sends.at(-1)))
    .toBe(`${alphaOrch}: Follow up for Alpha`);

  // Verify approval priority keeps amber badge while accessible label still reports unread results.
  await page.keyboard.press("Escape");
  await expect(bubble).toHaveCount(0);
  await page.evaluate(
    ([wsA, wsB, tB]) => {
      const mock = window.gramMock!;
      mock.simulateMessage(
        tB as never,
        {
          id: "m-beta-2",
          role: "assistant",
          parts: [{ type: "text", text: "Beta second update." }],
        } as never,
      );
      mock.simulateAskUser(wsA as never, {
        question: "Proceed with Alpha release?",
        options: [{ label: "Proceed" }, { label: "Wait" }],
      });
      void wsB;
    },
    [alphaId, betaId, betaOrch] as const,
  );
  await expect(count).toHaveAttribute("data-tone", "needs");
  // Alpha's background reply to "Follow up for Alpha" plus Beta's m-beta-2 are both unread.
  await expect(avatar).toHaveAccessibleName(/1 ask waiting.*2 replies ready/u);

  // Clicking the ask drop opens Decide without wiping Alpha's or Beta's unread replies.
  await page.getByTestId("companion-drop").click();
  await expect(page.getByTestId("companion-decide")).toBeVisible();
  await expect(avatar).toHaveAccessibleName(/1 ask waiting.*2 replies ready/u);
  await page.keyboard.press("Escape");
  await expect(bubble).toBeVisible();
  // Returning to Alpha's chat clears Alpha's reply, leaving Beta's unread item reachable in Peek.
  await expect(avatar).toHaveAccessibleName(/1 ask waiting.*1 reply ready/u);
  await bubble.getByTestId("companion-topline").click();
  const betaUnread = bubble.getByTestId("companion-peek").getByTestId("companion-unread-item");
  await expect(betaUnread).toHaveCount(1);
  await expect(betaUnread).toContainText("Beta ws");
  await betaUnread.click();
  await expect(sheet).toHaveAttribute("data-thread-id", betaOrch);
  await sheet.getByRole("button", { name: "Open in Gram" }).click();
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/t/${betaOrch}`));
});

/**
 * A stand-in desktop bridge for the companion window that records OS alerts, withdrawals and
 * speech, and tells surroundings only when the test pushes them (`probe.surroundings`): until
 * then the window has not heard from its shell, as after a launch or a reload.
 */
const probeBridge = ([key]: readonly [string]) => {
  sessionStorage.setItem(key, JSON.stringify({ voice: { speakReplies: true } }));
  let pushSurroundings: ((around: CompanionSurroundings) => void) | undefined;
  const calls = {
    notify: [] as { id?: string; title: string; body: string }[],
    withdraw: [] as string[],
    spoken: [] as string[],
    canceled: 0,
    passThrough: [] as boolean[],
  };
  (window as unknown as { probe: unknown }).probe = {
    calls,
    surroundings: (around: CompanionSurroundings) => pushSurroundings?.(around),
  };
  class MockUtterance {
    readonly text: string;
    constructor(text: string) {
      this.text = text;
    }
  }
  Object.defineProperty(window, "SpeechSynthesisUtterance", {
    configurable: true,
    value: MockUtterance,
  });
  Object.defineProperty(window, "speechSynthesis", {
    configurable: true,
    value: {
      speak: (u: { text: string }) => calls.spoken.push(u.text),
      cancel: () => {
        calls.canceled += 1;
      },
    },
  });
  Object.defineProperty(window, "gram", {
    configurable: true,
    value: {
      platform: "linux",
      onMenu: () => () => {},
      onNotificationClick: () => () => {},
      onNotificationAction: () => () => {},
      withdrawNotification: (id: string) => calls.withdraw.push(id),
      notify: (n: { id?: string; title: string; body: string }) => calls.notify.push(n),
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
        onSurroundings: (cb: (around: CompanionSurroundings) => void) => {
          pushSurroundings = cb;
          return () => {
            pushSurroundings = undefined;
          };
        },
        onDoNotDisturb: () => () => {},
        onPickWorkspace: () => () => {},
        passThrough: (on: boolean) => calls.passThrough.push(on),
        setQuiet() {},
        setWorkspaces() {},
        open: async () => {},
        close: async () => {},
        fit() {},
        moveBy: async () => {},
        placement: async () => "top-left",
        onClosed: () => () => {},
        setAwareness() {},
        focused: async () => ({ app: "Editor", title: "notes.md" }),
        look: async () => ({ ok: false, reason: "denied" }),
      },
    },
  });
};

test("quiet mode and screen sharing protect excerpts and opt-in speech, deduplicate OS alerts, and never replay stale alerts", async ({
  page,
}) => {
  await page.clock.install({ time: new Date(2026, 5, 15, 10, 0) });
  await page.addInitScript(probeBridge, [MOCK_SETTINGS_KEY] as const);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-deps");
  const avatar = page.getByTestId("companion-avatar");
  await expect(avatar).toBeVisible();

  const { workspaceId, orchId } = await page.evaluate(async () => {
    const mock = window.gramMock!;
    for (const summary of mock.world.threads()) {
      if (summary.thread.workspaceId === undefined) await mock.closeThread(summary.thread.id);
    }
    const project = mock.world.projects()[0]!;
    const created = await mock.saveWorkspace({
      name: "Quiet test ws",
      projectIds: [project.id],
      homeProjectId: project.id,
    });
    const orch = await mock.openOrchestrator({ workspaceId: created.workspace.id });
    return { workspaceId: created.workspace.id, orchId: orch.id };
  });

  // Start screen sharing: private excerpts, drops, OS alerts and opt-in speech must all stay quiet.
  await page.evaluate(() => {
    const p = (window as unknown as { probe: { surroundings: (a: CompanionSurroundings) => void } })
      .probe;
    p.surroundings({ fullscreen: false, sharing: true, classes: [] });
  });
  await expect(page.getByTestId("companion-anchor")).toHaveAttribute("data-quiet", "sharing");

  await page.evaluate(
    ([wsId, tId]) => {
      const mock = window.gramMock!;
      mock.simulateMessage(tId, {
        id: "u-secret-1",
        role: "user",
        parts: [{ type: "text", text: "Check secret" }],
      } as never);
      mock.simulateMessage(tId, {
        id: "m-secret-1",
        role: "assistant",
        parts: [{ type: "text", text: "SECRET_PAYROLL_421 is ready." }],
      } as never);
      mock.simulateAskUser(wsId, {
        question: "Approve SECRET_DEPLOY_99?",
        options: [{ label: "Yes" }, { label: "No" }],
      });
    },
    [workspaceId, orchId] as const,
  );

  await expect(page.getByTestId("companion-drop")).toHaveCount(0);
  await expect(avatar).toHaveAccessibleName(/quiet while sharing/u);
  const sharingName = (await avatar.getAttribute("aria-label")) ?? "";
  expect(sharingName).not.toContain("SECRET_PAYROLL_421");
  expect(sharingName).not.toContain("SECRET_DEPLOY_99");

  await avatar.hover();
  await page.clock.runFor(700);
  const hint = page.getByTestId("companion-hint");
  await expect(hint).toBeVisible();
  await expect(hint).toContainText("Quiet while sharing");
  await expect(hint).not.toContainText("SECRET_PAYROLL_421");
  await expect(hint).not.toContainText("SECRET_DEPLOY_99");
  await page.mouse.move(400, 400);
  await expect(hint).toHaveCount(0);

  const duringSharing = await page.evaluate(
    () =>
      (
        window as unknown as {
          probe: { calls: { notify: unknown[]; spoken: string[]; canceled: number } };
        }
      ).probe.calls,
  );
  expect(duringSharing.spoken).toEqual([]);
  expect(duringSharing.notify).toEqual([]);
  expect(duringSharing.canceled).toBeGreaterThan(0);

  // Stop sharing: the still-standing ask releases ONCE with 1 card and 1 OS alert; the reply during sharing does NOT replay speech.
  await page.evaluate(() => {
    const p = (window as unknown as { probe: { surroundings: (a: CompanionSurroundings) => void } })
      .probe;
    p.surroundings({ fullscreen: false, sharing: false, classes: [] });
  });
  await expect(page.getByTestId("companion-drop")).toHaveCount(1);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { probe: { calls: { notify: unknown[] } } }).probe.calls.notify
            .length,
      ),
    )
    .toBe(1);
  const afterSharing = await page.evaluate(
    () =>
      (
        window as unknown as {
          probe: { calls: { notify: { id?: string }[]; spoken: string[] } };
        }
      ).probe.calls,
  );
  expect(afterSharing.spoken).toEqual([]);

  // Opening the companion dismisses the card and withdraws the OS alert; closing does NOT replay it.
  await avatar.click();
  await expect(page.getByTestId("companion-bubble")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { probe: { calls: { withdraw: string[] } } }).probe.calls.withdraw
            .length,
      ),
    )
    .toBeGreaterThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("companion-drop")).toHaveCount(0);
  const afterClose = await page.evaluate(
    () =>
      (window as unknown as { probe: { calls: { notify: unknown[] } } }).probe.calls.notify.length,
  );
  expect(afterClose).toBe(1);

  // Calm opt-in speech works for a fresh reply, and DND suppresses a subsequent reply without replay.
  await page.evaluate((tId) => {
    window.gramMock!.simulateMessage(tId, {
      id: "m-calm-1",
      role: "assistant",
      parts: [{ type: "text", text: "All checks passed." }],
    } as never);
  }, orchId);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { probe: { calls: { spoken: string[] } } }).probe.calls.spoken,
      ),
    )
    .toEqual(["All checks passed."]);

  // Turn on DND, inject a private reply, verify hint hides it and speech stays silent even after DND ends.
  await avatar.click({ button: "right" });
  await page.locator("[data-testid=companion-dnd-choice][data-choice='1h']").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("companion-dnd-mark")).toBeVisible();

  await page.evaluate((tId) => {
    window.gramMock!.simulateMessage(tId, {
      id: "m-dnd-secret",
      role: "assistant",
      parts: [{ type: "text", text: "DND_CONFIDENTIAL_777." }],
    } as never);
  }, orchId);
  await avatar.hover();
  await page.clock.runFor(700);
  await expect(hint).toContainText("Do not disturb");
  await expect(hint).not.toContainText("DND_CONFIDENTIAL_777");
  await page.mouse.move(400, 400);

  await avatar.click({ button: "right" });
  await page.getByTestId("companion-dnd-end").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("companion-dnd-mark")).toHaveCount(0);
  const finalSpoken = await page.evaluate(
    () => (window as unknown as { probe: { calls: { spoken: string[] } } }).probe.calls.spoken,
  );
  expect(finalSpoken).toEqual(["All checks passed."]);
});

type Probe = {
  probe: {
    calls: { notify: unknown[]; withdraw: string[]; spoken: string[]; passThrough: boolean[] };
    surroundings: (around: CompanionSurroundings) => void;
  };
};

const CALM_AROUND: CompanionSurroundings = {
  fullscreen: false,
  sharing: false,
  classes: [],
  watched: true,
};

for (const { what, around, quiet } of [
  { what: "a screen share", around: { ...CALM_AROUND, sharing: true }, quiet: "sharing" },
  {
    what: "a fullscreen window",
    around: { ...CALM_AROUND, fullscreen: true },
    quiet: "fullscreen",
  },
  { what: "a meeting", around: { ...CALM_AROUND, classes: ["zoom"] }, quiet: "meeting" },
] as const) {
  test(`a companion window that opens or reloads during ${what} keeps replies, asks and alerts to itself from its first frame`, async ({
    page,
  }) => {
    await page.clock.install({ time: new Date(2026, 5, 15, 10, 0) });
    await page.addInitScript(probeBridge, [MOCK_SETTINGS_KEY] as const);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/t/t-deps");
    const avatar = page.getByTestId("companion-avatar");
    const anchor = page.getByTestId("companion-anchor");
    await expect(avatar).toBeVisible();
    await expect(anchor).toHaveAttribute("data-quiet", "unknown");
    const calls = () => page.evaluate(() => (window as unknown as Probe).probe.calls);
    const push = (next: CompanionSurroundings) =>
      page.evaluate((each) => (window as unknown as Probe).probe.surroundings(each), next);

    await page.evaluate(async () => {
      const mock = window.gramMock!;
      for (const summary of mock.world.threads()) {
        if (summary.thread.workspaceId === undefined) await mock.closeThread(summary.thread.id);
      }
      const project = mock.world.projects()[0]!;
      const created = await mock.saveWorkspace({
        name: "Reload quiet ws",
        projectIds: [project.id],
        homeProjectId: project.id,
      });
      const orch = await mock.openOrchestrator({ workspaceId: created.workspace.id });
      mock.simulateMessage(orch.id, {
        id: "m-reload-secret",
        role: "assistant",
        parts: [{ type: "text", text: "RELOAD_SECRET_314 is ready." }],
      } as never);
      mock.simulateAskUser(created.workspace.id, {
        question: "Ship RELOAD_ASK_271?",
        options: [{ label: "Yes" }, { label: "No" }],
      });
    });

    // Not yet told what the desktop is doing: nothing private shows, speaks or alerts.
    await avatar.hover();
    await page.clock.runFor(700);
    const hint = page.getByTestId("companion-hint");
    await expect(hint).toBeVisible();
    await expect(hint).not.toContainText("RELOAD_SECRET_314");
    await expect(hint).not.toContainText("RELOAD_ASK_271");
    await page.mouse.move(400, 400);
    await expect(page.getByTestId("companion-drop")).toHaveCount(0);
    expect(await calls()).toMatchObject({ notify: [], spoken: [] });

    // The shell answers with what was already going: still nothing.
    await push(around);
    await expect(anchor).toHaveAttribute("data-quiet", quiet);
    // Only a fullscreen window hides the icon and lets clicks through it; a hover never does.
    await expect.poll(async () => (await calls()).passThrough.at(-1)).toBe(around.fullscreen);
    if (around.fullscreen) await expect(anchor).toHaveAttribute("data-hidden", "true");
    else await expect(anchor).not.toHaveAttribute("data-hidden");
    await page.clock.runFor(1000);
    await expect(page.getByTestId("companion-drop")).toHaveCount(0);
    expect(await calls()).toMatchObject({ notify: [], spoken: [] });

    // Once it is over, the ask still standing drops once; the reply is never read out after.
    await push(CALM_AROUND);
    await expect(anchor).not.toHaveAttribute("data-quiet");
    await expect(anchor).not.toHaveAttribute("data-hidden");
    await expect.poll(async () => (await calls()).passThrough.at(-1)).toBe(false);
    await expect(page.getByTestId("companion-drop")).toHaveCount(1);
    await expect.poll(async () => (await calls()).notify.length).toBe(1);
    expect((await calls()).spoken).toEqual([]);
  });
}

test("the quiet controls say where the desktop isn't watched, and claim nothing there", async ({
  page,
}) => {
  await page.addInitScript(probeBridge, [MOCK_SETTINGS_KEY] as const);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-deps");
  const avatar = page.getByTestId("companion-avatar");
  await expect(avatar).toBeVisible();
  const push = (next: CompanionSurroundings) =>
    page.evaluate((each) => (window as unknown as Probe).probe.surroundings(each), next);
  const note = page.getByTestId("companion-quiet-unwatched");

  await push({ ...CALM_AROUND, watched: false });
  await expect(page.getByTestId("companion-anchor")).not.toHaveAttribute("data-quiet");
  await avatar.click({ button: "right" });
  await expect(page.getByTestId("companion-while-sharing")).toBeVisible();
  await expect(note).toBeVisible();
  await page.keyboard.press("Escape");

  await push(CALM_AROUND);
  await avatar.click({ button: "right" });
  await expect(page.getByTestId("companion-while-sharing")).toBeVisible();
  await expect(note).toHaveCount(0);
});
