import { expect, test, type Page } from "@playwright/test";

import { frames } from "../e2e/settled";
import { shot } from "../e2e/shots";

// The acceptance run for mounting Gram in an app of another's: the fixture app consumes only the
// built package, mounts it against the in-memory server, and adds two pages, a navigation group
// and a switcher.

const mounted = async (page: Page, path = "/") => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(path);
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-embed-shell", "on");
  return errors;
};

test("the whole app mounts from the built package, with its styles and theme", async ({ page }) => {
  const errors = await mounted(page);
  // Gram's own first screen, drawn by Gram's own code against the in-memory server.
  await expect(page.getByTestId("overview-sidebar")).toBeVisible();
  await expect(page.getByTestId("shell-titlebar")).toBeVisible();
  // The theme attributes the styles hang on, which Gram's own page sets in its HTML.
  await expect(page.locator("html")).toHaveAttribute("data-palette", "neutral-dark");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme-booting", "");
  // The stylesheet is the package's: the sidebar has its token's colour, not the page default.
  const sidebar = await page
    .getByTestId("overview-sidebar")
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(sidebar).not.toBe("rgba(0, 0, 0, 0)");
  // One of Gram's own pages, loaded as a lazy chunk of the package.
  await page.goto("/settings/about");
  await expect(page.getByRole("heading", { name: "About" }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("a responsive class of Gram's holds beside the app's own utilities", async ({ page }) => {
  await mounted(page);
  // The fixture's own pages use `flex`, so its build writes `.flex` after the package's
  // stylesheet, in the same layer. Unless that build also writes the package's classes, in one
  // order, its `.flex` comes after Gram's `@max-md:hidden` and a narrow container keeps the item.
  const display = await page.evaluate(() => {
    const box = document.createElement("div");
    box.style.containerType = "inline-size";
    box.style.width = "200px";
    const item = document.createElement("div");
    item.className = "flex @max-md:hidden";
    box.append(item);
    document.body.append(box);
    const drawn = getComputedStyle(item).display;
    box.remove();
    return drawn;
  });
  expect(display).toBe("none");
});

test("a thread the page gave the in-memory server opens at its own id", async ({ page }) => {
  const errors = await mounted(page);
  await page.goto("/t/page-notes");
  await expect(page.getByText("What did the nightly sweep close?")).toBeVisible();
  await expect(page.getByText("Three stale issues, all older than ninety days.")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a thread no machine came for asks the embedding app for another on Try again", async ({
  page,
}) => {
  const errors = await mounted(page, "/t/page-waiting?waiting-thread");
  await expect(page.getByTestId("pane-machine")).toHaveText("no machine");
  await expect(page.getByTestId("machine-wait-message")).toContainText(
    "Draft the release notes for 2.4.",
  );
  await expect(page.getByTestId("machine-wait-sentence")).toHaveText(
    "The machine couldn't be started: no capacity.",
  );
  await expect(page.getByTestId("machine-wait-failed")).toContainText(
    "What you sent is kept, and goes once a machine has started.",
  );
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("machine-wait-starting")).toContainText(
    "Starting a machine again · the first didn't start",
  );
  await expect(page.getByTestId("pane-machine")).toHaveText("machine starting");
  expect(await page.evaluate(() => window.embedStartedAgain)).toEqual(["page-waiting"]);
  expect(errors).toEqual([]);
});

test("the sidebar lists the added group, and its page opens inside Gram's shell", async ({
  page,
}) => {
  const errors = await mounted(page);
  const navigation = page.getByTestId("embed-navigation");
  await expect(navigation.getByRole("heading", { name: "Govern" })).toBeVisible();
  const policies = navigation.getByRole("link", { name: "Policies" });
  await expect(policies).not.toHaveAttribute("aria-current", "page");
  await policies.click();

  await expect(page).toHaveURL(/\/govern\/policies$/);
  await expect(page.getByTestId("fixture-policies")).toBeVisible();
  await expect(page.getByTestId("fixture-pathname")).toHaveText("/govern/policies");
  await expect(policies).toHaveAttribute("aria-current", "page");
  // Gram's shell is still around the page: its sidebar and title bar.
  await expect(page.getByTestId("overview-sidebar")).toBeVisible();
  await expect(page.getByTestId("shell-titlebar")).toBeVisible();
  // The title bar names the page, where Gram's own pages name the workspace and its views.
  await expect(page.getByTestId("embed-page-title")).toHaveText("Policies");
  await expect(page.getByTestId("workspace-switcher-button")).toHaveCount(0);

  // A link of the page's own moves the window without loading it again, and carries a parameter.
  await page.evaluate(() => {
    (window as unknown as { stayed: boolean }).stayed = true;
  });
  await page.getByRole("link", { name: "Agent 42" }).click();
  await expect(page.getByTestId("fixture-agent")).toHaveText("Agent a-42");
  // A page added with no name leaves the title bar as Gram's own pages have it.
  await expect(page.getByTestId("embed-page-title")).toHaveCount(0);
  // Under the group's destination, so it stays marked.
  expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(true);

  // A destination may be one of Gram's own pages, and the added page can send the window to one.
  await navigation.getByRole("link", { name: "Spend" }).click();
  await expect(page.getByTestId("usage-overview")).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("fixture-agent")).toBeVisible();
  expect(errors).toEqual([]);
});

test("an added page opens from its address, and from the palette", async ({ page }) => {
  const errors = await mounted(page, "/govern/agents/a-7");
  await expect(page.getByTestId("fixture-agent")).toHaveText("Agent a-7");

  await page.getByTestId("overview-search").click();
  await page.getByRole("combobox").fill("Policies");
  await page
    .getByRole("option", { name: /Policies/ })
    .first()
    .click();
  await expect(page.getByTestId("fixture-policies")).toBeVisible();
  expect(errors).toEqual([]);
});

test("the app's own pages and commands are found in the palette, and change with update", async ({
  page,
}) => {
  const errors = await mounted(page);
  await page.getByTestId("overview-search").click();
  const field = page.getByRole("combobox");
  // Nothing typed: the app's pages wait for a search.
  await expect(page.getByRole("group", { name: "Agents" })).toHaveCount(0);
  await field.fill("a-7");
  await page
    .getByRole("group", { name: "Agents" })
    .getByRole("option", { name: /Agent a-7/ })
    .click();
  await expect(page.getByTestId("fixture-agent")).toHaveText("Agent a-7");

  await page.evaluate(() =>
    (window as unknown as { embed: { update(next: object): void } }).embed.update({
      palette: {
        actions: [{ id: "open-a-9", label: "Open agent a-9", to: "/govern/agents/a-9" }],
      },
    }),
  );
  await page.getByTestId("overview-search").click();
  await page.getByRole("combobox").fill(">");
  const first = page.getByRole("group", { name: "Commands" }).getByRole("option").first();
  await expect(first).toContainText("Open agent a-9");
  await first.click();
  await expect(page.getByTestId("fixture-agent")).toHaveText("Agent a-9");
  expect(errors).toEqual([]);
});

test("the switcher is the embedding app's, in the sidebar and then in the title bar", async ({
  page,
}) => {
  const errors = await mounted(page);
  const inSidebar = page.locator('[data-testid="embed-switcher"][data-placement="sidebar"]');
  await expect(inSidebar.getByTestId("fixture-switcher")).toHaveText("Acme / Platform");
  // Its state is its own component's.
  await inSidebar.getByTestId("fixture-switcher").click();
  await expect(inSidebar.getByTestId("fixture-switcher")).toHaveText("Acme / Data");
  await expect(page.locator('[data-placement="titlebar"]')).toHaveCount(0);

  // Compact: a tile in the rail, and the group's destinations as icons.
  await page.getByTestId("overview-compact").click();
  await expect(page.locator('[data-testid="embed-switcher"][data-placement="rail"]')).toBeVisible();
  await expect(
    page.getByTestId("embed-rail-navigation").getByRole("link", { name: "Govern: Policies" }),
  ).toBeVisible();

  // Hidden (the strip leaves hiding to the key): the title bar carries it instead.
  await page.locator("main").click({ position: { x: 600, y: 300 } });
  await page.keyboard.press("ControlOrMeta+b");
  await expect(
    page.locator('[data-testid="embed-switcher"][data-placement="titlebar"]'),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

type Update = {
  embed: {
    update: (next: object) => void;
    navigate: (to: string) => Promise<void>;
  };
};

test("the navigation and the switcher can be replaced after mounting", async ({ page }) => {
  await mounted(page);
  const switcher = page.locator('[data-testid="embed-switcher"][data-placement="sidebar"]');
  await expect(switcher).toBeVisible();
  // What `update` names is replaced; the switcher, not named, stays.
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({
      navigation: [
        {
          id: "build",
          label: "Build",
          items: [{ id: "agents", label: "Agents", to: "/govern/agents/a-1" }],
        },
      ],
    });
  });
  const navigation = page.getByTestId("embed-navigation");
  await expect(navigation.getByRole("heading", { name: "Build" })).toBeVisible();
  await expect(navigation.getByRole("heading", { name: "Govern" })).toHaveCount(0);
  await expect(page.getByTestId("embed-navigation-main")).toHaveCount(0);
  await expect(switcher).toBeVisible();
  await navigation.getByRole("link", { name: "Agents" }).click();
  await expect(page.getByTestId("fixture-agent")).toHaveText("Agent a-1");

  // Named as undefined, it is taken away.
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({
      workspaceSwitcher: undefined,
    });
  });
  await expect(page.getByTestId("embed-switcher")).toHaveCount(0);
  await expect(navigation.getByRole("heading", { name: "Build" })).toBeVisible();
});

test("a group can lead the sidebar, above the threads, with counts", async ({ page }) => {
  const errors = await mounted(page);
  const main = page.getByTestId("embed-navigation-main");
  await expect(main.getByRole("heading", { name: "Build" })).toBeVisible();
  const runs = main.getByRole("link", { name: /Runs/ });
  await expect(runs.getByTestId("embed-navigation-count")).toHaveText("3");
  // Above the workspaces and threads, below Needs you and search.
  const top = async (testId: string) =>
    (await page.getByTestId(testId).first().boundingBox())?.y ?? Number.NaN;
  expect(await top("embed-navigation-main")).toBeGreaterThan(await top("overview-search"));
  expect(await top("embed-navigation-main")).toBeLessThan(await top("overview-section-solo"));

  // A count changes through `update`; a group with no heading lists its rows alone.
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({
      navigation: [
        {
          id: "build",
          placement: "main",
          items: [{ id: "runs", label: "Runs", to: "/govern/agents/a-1", count: 0 }],
        },
      ],
    });
  });
  await expect(main.getByRole("heading")).toHaveCount(0);
  await expect(main.getByTestId("embed-navigation-count")).toHaveCount(0);
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({
      navigation: [
        {
          id: "build",
          label: "Build",
          placement: "main",
          items: [{ id: "runs", label: "Runs", to: "/govern/agents/a-1", count: 12 }],
        },
      ],
    });
  });
  await expect(main.getByTestId("embed-navigation-count")).toHaveText("12");

  // Compact: the group's tiles above the foot's, a dot on the one with a count.
  await page.getByTestId("overview-compact").click();
  const railMain = page.getByTestId("embed-rail-navigation-main");
  const tile = railMain.getByRole("link", { name: "Build: Runs, 12" });
  await expect(tile.getByTestId("embed-navigation-dot")).toBeVisible();
  expect(await top("embed-rail-navigation-main")).toBeLessThan(await top("overview-rail-history"));
  expect(errors).toEqual([]);
});

test("the sidebar can leave Gram's workspaces and threads out", async ({ page }) => {
  const errors = await mounted(page);
  await expect(page.getByTestId("overview-section-solo")).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({ threads: "hidden" });
  });
  await expect(page.getByTestId("overview-section-solo")).toHaveCount(0);
  await expect(page.getByTestId("overview-section-doneToday")).toHaveCount(0);
  // The host's places and Gram's search stay.
  await expect(page.getByTestId("embed-navigation-main")).toBeVisible();
  await expect(page.getByTestId("overview-search")).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({ threads: "shown" });
  });
  await expect(page.getByTestId("overview-section-solo")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a thread can sit inside a page of the embedding app's", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mounted(page);
  await page.evaluate(() => (window as unknown as Update).embed.navigate("/threads"));
  const id = await page.getByTestId("threads-row").first().getAttribute("data-thread-id");
  await page.evaluate(
    (to) => (window as unknown as Update).embed.navigate(to),
    `/govern/beside/${id}`,
  );
  // The app's page and the thread side by side: its transcript, no header of its own.
  await expect(page.getByTestId("beside-own")).toBeVisible();
  const thread = page.getByTestId("shell-thread");
  await expect(thread.getByTestId("thread-view")).toBeVisible();
  await expect(thread.getByRole("button", { name: "Copy message" }).first()).toBeVisible();
  await expect(thread.getByTestId("pane-header")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a thread's working panels can sit inside a page of the embedding app's", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mounted(page);
  await page.evaluate(() => (window as unknown as Update).embed.navigate("/threads"));
  const id = await page.getByTestId("threads-row").first().getAttribute("data-thread-id");
  await page.evaluate(
    (to) => (window as unknown as Update).embed.navigate(to),
    `/govern/changes/${id}`,
  );
  // The four panels under their tabs, the diff first, beside the same thread.
  // The app's own words in the thread's empty prompt box.
  await expect(
    page.getByTestId("shell-thread").getByPlaceholder("Message this worker…"),
  ).toBeVisible();
  const panel = page.getByTestId("shell-thread-panel");
  await expect(panel.getByRole("tab")).toHaveText(["Diff", "Pull request", "Files", "Terminal"]);
  await expect(panel.getByRole("tab", { name: "Diff" })).toHaveAttribute("aria-selected", "true");
  await expect(panel.getByTestId("diff-panel")).toBeVisible();
  await panel.getByRole("tab", { name: "Files" }).click();
  await expect(panel.getByTestId("files-panel")).toBeVisible();
  await expect(page.getByTestId("shell-thread").getByTestId("thread-view")).toBeVisible();
  // A thread the server doesn't have says so in place of the panels.
  await page.evaluate(
    (to) => (window as unknown as Update).embed.navigate(to),
    "/govern/changes/no-such-thread",
  );
  await expect(panel).toContainText("This thread no longer exists.");
  expect(errors).toEqual([]);
});

test("the page of every thread and New take the embedding app's words", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mounted(page);
  // Gram's own: New is its menu, and the page is Threads with New task.
  await expect(page.getByTestId("new-entry").first()).toHaveAttribute("aria-haspopup", "menu");
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({
      threadsPage: {
        title: "Chat",
        newLabel: "New chat",
        kinds: {
          solo: "One agent",
          orchestrator: "Team lead",
          worker: "Team member",
        },
      },
      newEntry: { label: "New policy", to: "/govern/policies" },
    });
  });
  // New is one plain button to the app's own page.
  const add = page.getByTestId("new-entry").first();
  await expect(add).toHaveAccessibleName("New policy");
  await expect(add).not.toHaveAttribute("aria-haspopup", "menu");
  await add.click();
  await expect(page.getByTestId("fixture-policies")).toBeVisible();
  // The page of every thread, in the app's words; its button starts a chat.
  await page.evaluate(() => (window as unknown as Update).embed.navigate("/threads"));
  await expect(page.getByTestId("threads-page").getByRole("heading")).toHaveText("Chat");
  await expect(page.getByTestId("threads-new")).toHaveText("New chat");
  // The list narrows to what needs someone or what is at work, each with its count.
  const filter = page.getByTestId("threads-filter");
  await expect(filter.getByRole("radio", { name: /^All/ })).toBeChecked();
  const all = await page.getByTestId("threads-row").count();
  const running = filter.getByRole("radio", { name: /^Running/ });
  if (await running.isEnabled()) {
    await running.click();
    await expect(running).toBeChecked();
    expect(await page.getByTestId("threads-row").count()).toBeLessThan(all);
    await filter.getByRole("radio", { name: /^All/ }).click();
  }
  // A thread's kind is in the app's words too.
  const rows = page.getByTestId("threads-page");
  await expect(rows).toContainText("One agent");
  await expect(rows).not.toContainText("Solo");
  await page.getByTestId("threads-new").click();
  await expect(page).toHaveURL(/\/new$/);
  // The New form's choice for one agent carries the app's word, not "Chat".
  await expect(page.getByRole("radio", { name: /^One agent/ })).toBeVisible();
  await expect(page.getByRole("radio", { name: /^Chat/ })).toHaveCount(0);
  await page.getByRole("radio", { name: /^One agent/ }).click();
  await expect(page.getByRole("button", { name: /^Start chat/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Start agent", exact: true })).toBeVisible();
  // Who does it is two choices, an orchestrator or one agent; the app words them and the button.
  // An app built against an older Gram may still pass `newForm.task`, which was removed: it is
  // ignored, never a crash (`errors` stays empty below).
  await expect(page.getByTestId("new-who-worker")).toHaveCount(0);
  await page.evaluate(() => {
    const newForm = {
      task: "hidden",
      team: { label: "Crew", line: "A lead splits it up." },
      solo: { label: "Alone", start: "Start alone" },
    };
    (window as unknown as Update).embed.update({
      threadsPage: { kinds: { solo: "One agent" }, newForm },
    });
  });
  await expect(page.getByTestId("new-who-orchestrator")).toBeVisible();
  await expect(page.getByRole("radio", { name: /^Crew/ })).toBeVisible();
  await expect(page.getByRole("radio", { name: /^Alone/ })).toBeChecked();
  await expect(page.getByRole("button", { name: "Start alone", exact: true })).toBeVisible();
  // The bar is Gram's own until the app asks for a path: then it starts at the page of every
  // thread, names the New form, and leaves out the workspace's switcher and Chat · Board.
  await expect(page.getByTestId("titlebar-path")).toHaveCount(0);
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({
      threadsPage: { title: "Chat", bar: "path" },
    });
  });
  const path = page.getByTestId("titlebar-path");
  await expect(path.getByRole("link", { name: "Chat" })).toBeVisible();
  await expect(path).toContainText("New task");
  await expect(page.getByTestId("view-switcher")).toHaveCount(0);
  await expect(page.getByTestId("workspace-switcher-button")).toHaveCount(0);
  await path.getByRole("link", { name: "Chat" }).click();
  await expect(page).toHaveURL(/\/threads$/);
  // Taken away again, Gram's own words return.
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({
      threadsPage: undefined,
      newEntry: undefined,
    });
    void (window as unknown as Update).embed.navigate("/threads");
  });
  await expect(page.getByTestId("threads-page").getByRole("heading")).toHaveText("Threads");
  await expect(page.getByTestId("threads-new")).toHaveText("New task");
  await expect(page.getByTestId("new-entry").first()).toHaveAttribute("aria-haspopup", "menu");
  expect(errors).toEqual([]);
});

test("a thread in a place of the app's own starts its path at that place, without its machine", async ({
  page,
}) => {
  const errors = await mounted(page, "/t/t-flaky");
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({
      threadsPage: {
        title: "Code",
        bar: "path",
        places: [
          {
            name: "Limits",
            path: "/t/$threadId",
            list: "/govern/limits",
            machine: "hidden",
            ids: ["t-flaky"],
          },
        ],
      },
    });
  });
  const path = page.getByTestId("titlebar-path");
  await expect(path.getByRole("link", { name: "Limits" })).toBeVisible();
  await expect(path.getByRole("link", { name: "Code" })).toHaveCount(0);
  await expect(page.getByTestId("pane-machine")).toHaveCount(0);
  await path.getByRole("link", { name: "Limits" }).click();
  await expect(page).toHaveURL(/\/govern\/limits$/);
  expect(errors).toEqual([]);
});

test("the page of every thread can open on the workspaces, in the app's word for one", async ({
  page,
}) => {
  const errors = await mounted(page);
  await page.evaluate(() => {
    const embed = (window as unknown as Update).embed;
    embed.update({
      threadsPage: {
        title: "Coding",
        kinds: { solo: "Standalone agent" },
        workspaces: { noun: "Project", plural: "Projects" },
      },
    });
    void embed.navigate("/threads");
  });
  // The page opens on the list of workspaces, named as the app names them, with both counted.
  const view = page.getByTestId("threads-view");
  await expect(view.getByRole("radio", { name: /^Projects \d+/ })).toBeChecked();
  await expect(view.getByRole("radio", { name: /^Threads \d+/ })).not.toBeChecked();
  await expect(page.getByTestId("threads-search")).toHaveCount(0);
  // With no workspace yet the list says what one is, and starts one or a thread in none: the
  // header offers neither a second time.
  await expect(page.getByTestId("threads-new-workspace")).toHaveCount(0);
  await expect(page.getByTestId("threads-new")).toHaveCount(0);
  const empty = page.getByTestId("workspaces-empty");
  await expect(empty).toContainText("No project yet");
  await expect(empty).toContainText("A project is an orchestrator and its workers");
  await expect(page.getByTestId("workspaces-empty-new")).toHaveText("New project");
  await expect(page.getByTestId("workspaces-empty-solo")).toHaveText("Start a standalone agent");
  await expect(page.getByTestId("workspaces-outside")).toHaveCount(0);
  await page.evaluate(() =>
    (
      window as unknown as {
        gramMock: { simulateOrchestration: () => Promise<unknown> };
      }
    ).gramMock.simulateOrchestration(),
  );
  // Once there is one, the header offers a new one and a task.
  await expect(page.getByTestId("threads-new-workspace")).toHaveText("New project");
  await expect(page.getByTestId("threads-new")).toHaveText("New task");
  // The threads in no workspace are counted under the list, a click from where they are listed.
  await expect(page.getByTestId("workspaces-outside")).toContainText(
    /\d+ threads outside a project/,
  );
  // A workspace's row: its name, what runs or that nothing does, its autonomy and its actions.
  const row = page.getByTestId("workspaces-row").first();
  await expect(row.getByTestId("workspaces-row-open")).not.toBeEmpty();
  await expect(row.getByTestId("workspaces-row-facts")).toContainText(/running|Paused/);
  await expect(row.getByTestId("workspaces-row-autonomy")).toBeVisible();
  await expect(row.getByTestId("workspaces-row-board")).toBeVisible();
  await expect(row.getByTestId("workspaces-row-settings")).toBeVisible();
  // Pausing it turns its task into Resume, and resuming brings the task back.
  const id = await row.getAttribute("data-workspace-id");
  const same = page.locator(`[data-testid="workspaces-row"][data-workspace-id="${id}"]`);
  await same.getByTestId("workspaces-row-pause").click();
  await expect(same).toHaveAttribute("data-paused", "true");
  await expect(same.getByTestId("workspaces-row-facts")).toContainText("Paused");
  await expect(same.getByTestId("workspaces-row-new")).toHaveCount(0);
  await same.getByTestId("workspaces-row-resume").click();
  await expect(same).not.toHaveAttribute("data-paused", "true");
  // The threads are one click away, and the list comes back as it was left.
  await view.getByRole("radio", { name: /^Threads/ }).click();
  await expect(page.getByTestId("threads-search")).toBeVisible();
  await expect(page.getByTestId("workspaces-row")).toHaveCount(0);
  await view.getByRole("radio", { name: /^Projects/ }).click();
  // A task for one workspace starts on it.
  await same.getByTestId("workspaces-row-new").click();
  await expect(page).toHaveURL(new RegExp(`/new-task\\?.*workspace=${id}`));
  // New project opens the form that starts one.
  await page.evaluate(() => (window as unknown as Update).embed.navigate("/threads"));
  await page.getByTestId("threads-new-workspace").click();
  await expect(page).toHaveURL(/\/new-workspace$/);
  // Left out again, the page lists the threads alone.
  await page.evaluate(() => {
    const embed = (window as unknown as Update).embed;
    embed.update({ threadsPage: undefined });
    void embed.navigate("/threads");
  });
  await expect(page.getByTestId("threads-view")).toHaveCount(0);
  await expect(page.getByTestId("threads-new-workspace")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("the right panel can be kept to threads in a repository", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Mounted at `path`, then kept to threads in a repository.
  const codeOnly = async (path: string) => {
    await page.goto(path);
    await page.waitForFunction(() => (window as unknown as Partial<Update>).embed !== undefined);
    await page.evaluate(() => {
      (window as unknown as Update).embed.update({ panel: "code" });
    });
  };
  const toggle = page.getByTestId("titlebar-panels").getByRole("button", { name: /right panel/ });
  // Gram's own default: the toggle on every page.
  await mounted(page);
  await expect(toggle).toBeVisible();
  // Home and an added page: no panel and no toggle, and the key does nothing.
  await codeOnly("/");
  await expect(toggle).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Alt+b");
  await expect(page.getByTestId("right-panel")).toHaveCount(0);
  await page.getByTestId("embed-navigation").getByRole("link", { name: "Policies" }).click();
  await expect(page.getByTestId("fixture-policies")).toBeVisible();
  await expect(toggle).toHaveCount(0);
  await expect(page.getByTestId("right-panel")).toHaveCount(0);
  // A thread outside a repository has neither; one in a worktree keeps both.
  await codeOnly("/t/t-background");
  await expect(page.getByTestId("thread-view")).toBeVisible();
  await expect(toggle).toHaveCount(0);
  await codeOnly("/t/t-flaky");
  await expect(toggle).toBeVisible();
  await expect(page.getByTestId("right-panel")).toBeVisible();
  // Back to Gram's own: the toggle is everywhere again.
  await mounted(page);
  await expect(toggle).toBeVisible();
  expect(errors).toEqual([]);
});

test("a headless server reports no setup problems of its own machine", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // What a headless server answers: it looked for nothing, so no tool and no sign-in. One from
  // before `headless` lists no tool either; a server that looked lists each, found or not.
  const answer = async (from: "headless" | "older" | "looked") => {
    await page.evaluate(
      ([key, value]) => sessionStorage.setItem(key!, value!),
      [
        "gram.mock.launchChecks",
        JSON.stringify({
          tools:
            from === "looked"
              ? ["claude", "codex", "git", "gh"].map((tool) => ({
                  tool,
                  found: false,
                }))
              : [],
          claudeSignIn: "unknown",
          ghSignedIn: false,
          ...(from === "headless" ? { headless: true } : {}),
        }),
      ],
    );
    await page.reload();
    await expect(page.getByTestId("app-shell")).toBeVisible();
  };
  const banner = page.getByTestId("launch-checks-banner");
  const chip = page.getByTestId("launch-issues-chip");
  await mounted(page, "/t/t-flaky");
  await answer("headless");
  // Neither the banner nor its title-bar chip, on a thread in a repository or on home.
  await expect(page.getByTestId("thread-view")).toBeVisible();
  await expect(banner).toHaveCount(0);
  await expect(chip).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await expect(banner).toHaveCount(0);
  await expect(chip).toHaveCount(0);
  await page.goto("/t/t-flaky");
  await answer("older");
  await expect(page.getByTestId("thread-view")).toBeVisible();
  await expect(banner).toHaveCount(0);
  await expect(chip).toHaveCount(0);
  // A server that looked and found nothing: that is what's missing there.
  await answer("looked");
  await expect(banner).toContainText("Neither Claude Code nor Codex is installed");
  expect(errors).toEqual([]);
});

test("compact, the sidebar is a quiet strip that opens over the page on hover", async ({
  page,
}) => {
  const errors = await mounted(page, "/govern/policies");
  await page.getByTestId("overview-compact").click();
  const strip = page.getByTestId("overview-rail");
  await expect(strip).toHaveAttribute("data-hosted", "");
  // What the open sidebar holds, in its order, and no workspace or thread tiles.
  await expect(strip.getByTestId("embed-switcher")).toBeVisible();
  await expect(strip.getByTestId("overview-rail-needs-you-dot")).toBeVisible();
  await expect(strip.getByTestId("overview-rail-search")).toBeVisible();
  await expect(strip.getByRole("link", { name: "Govern: Policies" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(strip.getByTestId("overview-rail-history")).toBeVisible();
  await expect(page.getByTestId("overview-tile")).toHaveCount(0);
  // Once the column has finished narrowing.
  await expect.poll(async () => (await strip.boundingBox())?.width).toBe(60);
  const mainBox = await page.locator("main").boundingBox();

  // Resting on it opens the sidebar beside it, over the page: the page doesn't move.
  const overlay = page.getByTestId("overview-rail-overlay");
  await strip.hover({ position: { x: 20, y: 400 } });
  await expect(overlay).toBeVisible();
  await expect
    .poll(async () => {
      const [over, beside] = [await overlay.boundingBox(), await strip.boundingBox()];
      return Math.round((over?.x ?? 0) - (beside?.x ?? 0) - (beside?.width ?? 0));
    })
    .toBe(0);
  expect((await page.locator("main").boundingBox())?.x).toBe(mainBox?.x);
  await expect(overlay.getByTestId("embed-navigation-main")).toBeVisible();
  // While it is open the strip's tooltips keep away: the sidebar says each name.
  // A hint opens in the hover's own handler (no delay), so once the hover is in and drawn it would show.
  await strip.getByRole("link", { name: "Build: Home" }).hover();
  await frames(page);
  await expect(page.locator('[data-slot="tooltip-content"][data-open]')).toHaveCount(0);
  // Leaving both closes it.
  await page.mouse.move(900, 400);
  await expect(overlay).toHaveCount(0);

  // Escape closes it; a row picked in it closes it as it goes there.
  await strip.hover({ position: { x: 20, y: 400 } });
  await expect(overlay).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(overlay).toHaveCount(0);
  await page.mouse.move(900, 400);
  await strip.hover({ position: { x: 20, y: 400 } });
  await overlay.getByRole("link", { name: "Limits" }).click();
  await expect(page.getByTestId("fixture-cap")).toBeVisible();
  await expect(overlay).toHaveCount(0);

  // The keyboard opens it too, and its pin keeps the sidebar open.
  await page.mouse.move(900, 400);
  await strip.getByTestId("overview-rail-search").focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(overlay).toBeVisible();
  await overlay.getByTestId("overview-pin").click();
  await expect(page.getByTestId("overview-rail")).toHaveCount(0);
  await expect(page.getByTestId("overview-sidebar")).toBeVisible();
  await expect(page.getByTestId("overview-compact")).toBeVisible();
  expect(errors).toEqual([]);
});

test("the embedding app's home is the page at the root, with no first run", async ({ page }) => {
  const errors = await mounted(page);
  await expect(page.getByTestId("fixture-home")).toBeVisible();
  await expect(page.getByTestId("embed-page-title")).toHaveText("Home");
  // Gram's own home and its welcome are not shown.
  await expect(page.getByTestId("home-empty")).toHaveCount(0);
  await expect(page.getByTestId("welcome")).toHaveCount(0);
  const home = page.getByTestId("embed-navigation-main").getByRole("link", { name: "Home" });
  await expect(home).toHaveAttribute("aria-current", "page");
  // Away and back by the group's row.
  await page.getByTestId("embed-navigation-main").getByRole("link", { name: /Runs/ }).click();
  await expect(page.getByTestId("fixture-agent")).toBeVisible();
  await home.click();
  await expect(page.getByTestId("fixture-home")).toBeVisible();
  expect(errors).toEqual([]);
});

test("every thread is on a page of its own, which the sidebar can lead to", async ({ page }) => {
  const errors = await mounted(page);
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({ threads: "hidden" });
  });
  await page.getByTestId("embed-navigation-main").getByRole("link", { name: "Threads" }).click();
  await expect(page).toHaveURL(/\/threads$/);
  const list = page.getByTestId("threads-list");
  const rows = list.getByTestId("threads-row");
  await expect(rows.first()).toBeVisible();
  const count = await rows.count();
  expect(count).toBeGreaterThan(3);
  // Those that need you come first.
  const marks = await rows.evaluateAll((elements) =>
    elements.map((element) => element.hasAttribute("data-needs-you")),
  );
  expect(marks.indexOf(false)).toBeGreaterThan(0);
  expect(marks.slice(marks.indexOf(false))).not.toContain(true);

  // Search narrows the list; a row opens its thread.
  await page.getByTestId("threads-search").fill("date library");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Pick a date library");
  await rows.first().click();
  await expect(page).toHaveURL(/\/t\/[^/]+$/);

  // New task starts one.
  await page.goBack();
  await page.getByTestId("threads-new").click();
  await expect(page).toHaveURL(/\/new/);
  expect(errors).toEqual([]);
});

test("the current place's highlight glides between rows, and pages arrive", async ({ page }) => {
  const errors = await mounted(page, "/govern/policies");
  const navigation = page.getByTestId("embed-navigation");
  const glide = navigation.getByTestId("embed-navigation-glide");
  const over = async (name: string) => {
    const [mark, row] = [
      await glide.boundingBox(),
      await navigation.getByRole("link", { name }).boundingBox(),
    ];
    return Math.round(Math.abs((mark?.y ?? -99) - (row?.y ?? 0)));
  };
  await expect(glide).toBeVisible();
  await expect.poll(() => over("Policies")).toBeLessThanOrEqual(1);
  await navigation.getByRole("link", { name: "Limits" }).click();
  await expect.poll(() => over("Limits")).toBeLessThanOrEqual(1);
  // One highlight for the list: the rows draw none of their own.
  const fill = await navigation
    .getByRole("link", { name: "Limits" })
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(fill).toBe("rgba(0, 0, 0, 0)");
  // The kit's page arrives part by part, and the title bar's name fades in.
  await expect(page.locator('[data-slot="page"]')).toHaveClass(/gram-stagger/);
  await expect(page.getByTestId("embed-page-title")).toHaveClass(/gram-fade/);
  // Off the group's pages, there is nothing to mark.
  await page.getByTestId("embed-navigation-main").getByRole("link", { name: "Threads" }).click();
  await expect(glide).toBeHidden();
  expect(errors).toEqual([]);
});

test("the embedding app can count what needs someone itself", async ({ page }) => {
  const errors = await mounted(page, "/govern/limits");
  const pill = page.getByTestId("overview-needs-you");
  await expect(pill).toContainText("need you");
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({
      attention: { count: 5, label: "5 to review", to: "/govern/policies" },
    });
  });
  await expect(pill).toHaveText("5 to review");
  await pill.click();
  await expect(page.getByTestId("fixture-policies")).toBeVisible();

  // The compact strip's tile follows the same count, and goes to the same place.
  await page.getByTestId("overview-compact").click();
  await expect(page.getByTestId("overview-rail-needs-you")).toHaveAccessibleName("5 to review");
  await expect(page.getByTestId("overview-rail-needs-you-dot")).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({ attention: { count: 0 } });
  });
  await expect(page.getByTestId("overview-rail-needs-you-dot")).toHaveCount(0);
  await page.getByTestId("overview-rail").hover({ position: { x: 20, y: 400 } });
  await expect(page.getByTestId("overview-rail-overlay")).toBeVisible();
  // At 0 the pill hides.
  await expect(
    page.getByTestId("overview-rail-overlay").getByTestId("overview-needs-you"),
  ).toHaveCount(0);
  // Taken away, Gram's own count is back.
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({ attention: undefined });
  });
  await expect(
    page.getByTestId("overview-rail-overlay").getByTestId("overview-needs-you"),
  ).toContainText("need you");
  expect(errors).toEqual([]);
});

test("the sidebar can be drawn roomy, with the app's head and account", async ({ page }) => {
  const errors = await mounted(page, "/govern/agents/a-1");
  await page.evaluate(() => {
    const w = window as unknown as Update & { fixtureSidebar: object };
    w.embed.update({ sidebar: w.fixtureSidebar });
  });
  const sidebar = page.getByTestId("overview-sidebar");
  await expect(sidebar).toHaveAttribute("data-look", "roomy");
  // Edge to edge, on Gram's own surface: no inset card.
  const box = await sidebar.boundingBox();
  expect(box?.x).toBe(0);
  expect(box?.y).toBe(0);
  await expect(sidebar).toHaveCSS("border-top-left-radius", "0px");
  // The app's head, with Collapse and New beside it; Hide is not at the head.
  await expect(sidebar.getByTestId("fixture-brand")).toBeVisible();
  await expect(sidebar.getByTestId("overview-hide")).toHaveCount(0);
  // Headings in small capitals, rows 40 px tall.
  const heading = sidebar.getByTestId("embed-navigation-heading").first();
  await expect(heading).toHaveCSS("text-transform", "uppercase");
  const limits = sidebar.getByTestId("embed-navigation-main").getByRole("link", { name: /Runs/ });
  expect((await limits.boundingBox())?.height).toBe(40);
  // The current row: a bold label on the glide, which fills the whole row as a hover does.
  await expect(limits).toHaveAttribute("aria-current", "page");
  await expect(limits).toHaveCSS("font-weight", "600");
  const glide = page.getByTestId("embed-navigation-main").getByTestId("embed-navigation-glide");
  const row = await limits.boundingBox();
  await expect.poll(async () => (await glide.boundingBox())?.width).toBe(row?.width);
  // Search's shortcut as key caps, above the list rather than in it: it stays as the list scrolls.
  await expect(sidebar.getByTestId("key-caps").locator("kbd")).toHaveCount(2);
  expect(
    await sidebar
      .getByTestId("overview-search")
      .evaluate((search) => search.closest(".overflow-y-auto") === null),
  ).toBe(true);
  // The foot: one row of icons, each named, and the account under it.
  const foot = sidebar.getByTestId("overview-roomy-foot");
  const icons = foot.getByTestId("overview-roomy-foot-icons");
  await expect(icons.getByRole("link", { name: /Limits/ })).toBeVisible();
  await expect(icons.getByTestId("overview-history")).toHaveAccessibleName("History");
  await expect(icons.getByTestId("overview-settings")).toHaveAccessibleName("Settings");
  await expect(foot.getByTestId("fixture-account")).toBeVisible();
  // Collapse is an icon at the head.
  await expect(foot.getByTestId("overview-compact")).toHaveCount(0);
  await sidebar.getByTestId("overview-compact").click();
  await expect(page.getByTestId("overview-rail")).toBeVisible();
  // Over the page from the strip it keeps the look, with no Collapse of its own.
  await page.getByTestId("overview-rail").hover({ position: { x: 20, y: 400 } });
  const overlay = page.getByTestId("overview-rail-overlay");
  await expect(overlay.getByTestId("overview-sidebar")).toHaveAttribute("data-look", "roomy");
  await expect(overlay.getByTestId("overview-compact")).toHaveCount(0);
  // The current place's fill is drawn there too, from the overlay's first frame.
  await expect(
    overlay.getByTestId("embed-navigation-main").getByTestId("embed-navigation-glide"),
  ).toBeVisible();
  await expect(overlay.getByTestId("overview-pin")).toBeVisible();
  await overlay.getByTestId("overview-pin").click();
  // Back to the standard look: the toggles at the head again, the account above History.
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({ sidebar: undefined });
  });
  await expect(sidebar).not.toHaveAttribute("data-look", "roomy");
  await expect(sidebar.getByTestId("overview-hide")).toBeVisible();
  expect(errors).toEqual([]);
});

test("the theme can draw the sidebar inset, with glyphs of its colour; without it, it is flush", async ({
  page,
}) => {
  const shape = () =>
    page.getByTestId("overview-sidebar").evaluate((element) => {
      const style = getComputedStyle(element);
      const icon = (id: string) => {
        const control = element.querySelector(`[data-testid="${id}"]`)!;
        return {
          control: getComputedStyle(control).color,
          svg: getComputedStyle(control.querySelector("svg")!).color,
        };
      };
      return {
        margin: style.margin,
        radius: style.borderTopLeftRadius,
        edges: [style.borderTopWidth, style.borderRightWidth, style.borderLeftWidth],
        hide: icon("overview-hide"),
        search: icon("overview-search"),
      };
    });
  const errors = await mounted(page);
  const flush = await shape();
  expect(flush.margin).toBe("0px");
  expect(flush.radius).toBe("0px");
  expect(flush.edges).toEqual(["0px", "1px", "0px"]);
  expect(flush.hide.svg).toBe(flush.hide.control);
  expect(flush.search.svg).toBe(flush.search.control);

  errors.push(...(await mounted(page, "/?inset-sidebar")));
  const inset = await shape();
  expect(inset.margin).toBe("8px");
  expect(inset.radius).not.toBe("0px");
  expect(inset.edges).toEqual(["1px", "1px", "1px"]);
  expect(inset.hide.svg).toBe("rgb(214, 160, 92)");
  expect(inset.search.svg).toBe("rgb(214, 160, 92)");
  expect(inset.search.control).toBe(flush.search.control);
  expect(errors).toEqual([]);
});

/** `#rrggbb` as `getComputedStyle` names it. */
const rgb = (hex: string) =>
  `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;

test("defaults give the look by name until the person picks their own", async ({ page }) => {
  const errors = await mounted(page, "/?look-defaults");
  const look = () =>
    page.evaluate(() => {
      const root = document.documentElement;
      const sidebar = document.querySelector('[data-testid="overview-sidebar"]')!;
      const search = sidebar.querySelector('[data-testid="overview-search"] svg')!;
      return {
        palette: root.dataset["palette"],
        sidebar: root.dataset["sidebar"],
        backdrop: root.dataset["backdrop"],
        picture: document.querySelector("#gram-backdrop svg") !== null,
        margin: getComputedStyle(sidebar).margin,
        icon: getComputedStyle(search).color,
        accentText: getComputedStyle(root).getPropertyValue("--accent-text").trim(),
      };
    });
  const started = await look();
  expect(started).toMatchObject({
    palette: "petrol-dark~plum",
    sidebar: "inset",
    backdrop: "fjord",
    picture: true,
    margin: "8px",
  });
  // The glyphs take the accent's text colour, written as a token, not a colour of the app's.
  expect(started.icon).toBe(rgb(started.accentText));

  // The person's own choices win over the defaults.
  await page.evaluate(async () => {
    const mock = (
      window as unknown as { gramMock: { simulateSettingsChange(patch: object): Promise<void> } }
    ).gramMock;
    await mock.simulateSettingsChange({
      appearance: { paletteId: "rose-dark", accent: "palette", backdrop: "off", sidebar: "flush" },
    });
  });
  await expect
    .poll(look)
    .toMatchObject({ palette: "rose-dark", sidebar: "flush", backdrop: "off", picture: false });
  expect(errors).toEqual([]);
});

test("a collapsible group starts closed, keeps its place in view, and stays as it was left", async ({
  page,
}) => {
  const errors = await mounted(page);
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({
      navigation: [
        {
          id: "manage",
          label: "Manage",
          placement: "main",
          collapsible: true,
          collapsed: true,
          items: [
            {
              id: "agents",
              label: "Agents",
              to: "/govern/agents/a-1",
              count: 2,
            },
            { id: "policies", label: "Policies", to: "/govern/policies" },
          ],
        },
      ],
    });
  });
  const main = page.getByTestId("embed-navigation-main");
  const toggle = main.getByTestId("embed-navigation-toggle");
  // Closed: the heading is a button, says it is closed, and counts what it hides.
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(main.getByRole("heading", { name: /Manage/ })).toBeVisible();
  await expect(main.getByTestId("embed-navigation-item")).toHaveCount(0);
  await expect(toggle.getByTestId("embed-navigation-hidden-count")).toHaveText("2");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(main.getByTestId("embed-navigation-item")).toHaveCount(2);
  await expect(toggle.getByTestId("embed-navigation-hidden-count")).toHaveCount(0);
  // Closed again, the row the window is at stays, and the count leaves its own out.
  await main.getByRole("link", { name: /Policies/ }).click();
  await toggle.click();
  await expect(main.getByTestId("embed-navigation-item")).toHaveCount(1);
  await expect(main.getByRole("link", { name: /Policies/ })).toHaveAttribute(
    "aria-current",
    "page",
  );
  // The person's choice outlives a reload; the compact strip lists every row either way.
  await toggle.click();
  await page.reload();
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as Update).embed.update({
      navigation: [
        {
          id: "manage",
          label: "Manage",
          placement: "main",
          collapsible: true,
          collapsed: true,
          items: [{ id: "agents", label: "Agents", to: "/govern/agents/a-1" }],
        },
      ],
    });
  });
  await expect(main.getByTestId("embed-navigation-toggle")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  expect(errors).toEqual([]);
});

test("a roomy sidebar with a collapsible group never scrolls sideways", async ({ page }) => {
  const errors = await mounted(page);
  await page.evaluate(() => {
    const w = window as unknown as Update & { fixtureSidebar: object };
    w.embed.update({
      sidebar: w.fixtureSidebar,
      navigation: [
        {
          id: "manage",
          label: "Manage",
          placement: "main",
          collapsible: true,
          items: [{ id: "policies", label: "Policies", to: "/govern/policies" }],
        },
      ],
    });
  });
  const sidebar = page.getByTestId("overview-sidebar");
  const toggle = sidebar.getByTestId("embed-navigation-toggle");
  await expect(toggle).toBeVisible();
  // The heading's button stays inside the list, so the list shows no sideways scrollbar.
  const list = await sidebar.getByTestId("embed-navigation-main").boundingBox();
  const heading = await toggle.boundingBox();
  expect((heading?.x ?? 0) + (heading?.width ?? 0)).toBeLessThanOrEqual(
    (list?.x ?? 0) + (list?.width ?? 0),
  );
  const overflow = await sidebar.evaluate((root) =>
    [root, ...root.querySelectorAll("*")]
      .filter((el) => /auto|scroll/.test(getComputedStyle(el).overflowX))
      .some((el) => el.scrollWidth > el.clientWidth),
  );
  expect(overflow).toBe(false);
  expect(errors).toEqual([]);
});

test("with the peek off, a resting pointer leaves the strip alone and its Expand tile opens it", async ({
  page,
}) => {
  const errors = await mounted(page);
  await page.evaluate(() => {
    const own = window as unknown as Update & { fixtureSidebar: object };
    own.embed.update({ sidebar: { ...own.fixtureSidebar, peek: false } });
  });
  await page.getByTestId("overview-sidebar").getByTestId("overview-compact").click();
  const rail = page.getByTestId("overview-rail");
  // Longer than the strip waits before it opens under a resting pointer, on the installed clock.
  // The hover waits for the strip to show.
  await page.clock.install();
  await rail.hover({ position: { x: 20, y: 400 } });
  await page.clock.runFor(800);
  await expect(page.getByTestId("overview-rail-overlay")).toHaveCount(0);
  await rail.getByTestId("overview-expand").click();
  await expect(rail).toHaveCount(0);
  await expect(page.getByTestId("overview-sidebar")).toBeVisible();
  // With the peek on (the default), the strip has no Expand tile.
  await page.evaluate(() => {
    const own = window as unknown as Update & { fixtureSidebar: object };
    own.embed.update({ sidebar: own.fixtureSidebar });
  });
  await page.getByTestId("overview-sidebar").getByTestId("overview-compact").click();
  await expect(page.getByTestId("overview-rail").getByTestId("overview-expand")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("an address with no page says so in the shell, with the way home", async ({ page }) => {
  const errors = await mounted(page, "/govern/nowhere");
  const notFound = page.getByTestId("not-found");
  await expect(notFound.getByTestId("empty-title")).toHaveText("Nothing here");
  await expect(notFound).toContainText("/govern/nowhere");
  // The shell is still around it.
  await expect(page.getByTestId("overview-sidebar")).toBeVisible();
  await page.getByTestId("not-found-home").click();
  await expect(page.getByTestId("not-found")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  expect(errors).toEqual([]);
});

test("the app runs under a path of the embedding app's choosing", async ({ page }) => {
  const errors = await mounted(page, "/w/acme/");
  await page.getByTestId("embed-navigation").getByRole("link", { name: "Policies" }).click();
  await expect(page).toHaveURL(/\/w\/acme\/govern\/policies$/);
  // The page is told its path as the app names it, without the path it is served under.
  await expect(page.getByTestId("fixture-pathname")).toHaveText("/govern/policies");

  // A deep link under the path lands on the page it names, Gram's own included.
  await page.goto("/w/acme/settings/about");
  await expect(page.getByRole("heading", { name: "About" }).first()).toBeVisible();
  await page.goto("/w/acme/govern/agents/a-9");
  await expect(page.getByTestId("fixture-agent")).toHaveText("Agent a-9");
  expect(errors).toEqual([]);
});

test("an added page uses Gram's own controls and its theme's names", async ({ page }) => {
  const errors = await mounted(page, "/govern/policies");
  // Gram's button, from the package's kit: the outline variant has the theme's border.
  const button = page.getByTestId("fixture-button");
  await expect(button).toHaveClass(/group\/button/);
  const border = await button.evaluate((element) => getComputedStyle(element).borderTopWidth);
  expect(border).toBe("1px");
  // The kit's tooltip opens under the app's own provider.
  await button.hover();
  await expect(page.locator('[data-slot="tooltip-content"][data-open]')).toHaveText(
    "Opens Gram's own About page",
  );

  // The page's own Tailwind build knows the theme's names: a surface colour, a type step and a
  // named space, each resolved from the tokens the app's stylesheet sets.
  const themed = await page.getByTestId("fixture-themed").evaluate((element) => {
    const style = getComputedStyle(element);
    const root = getComputedStyle(document.documentElement);
    return {
      background: style.backgroundColor,
      padding: style.paddingTop,
      size: style.fontSize,
      // The token is in rem, on the page's root size.
      metaSize: `${Number.parseFloat(root.getPropertyValue("--type-meta-size")) * Number.parseFloat(root.fontSize)}px`,
    };
  });
  expect(themed.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(themed.padding).toBe("8px");
  expect(themed.size).toBe(themed.metaSize);

  await button.click();
  await expect(page.getByRole("heading", { name: "About" }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("an added page is a page of settings, from the kit's pieces", async ({ page }) => {
  const errors = await mounted(page, "/govern/limits");
  await expect(page.getByRole("heading", { name: "Limits", level: 1 }).last()).toBeVisible();
  await expect(page.locator('[data-slot="page"]')).toBeVisible();
  const group = page.getByRole("region", { name: "Spend" });
  await expect(group.getByRole("heading", { name: "Spend" })).toBeVisible();

  // A field with its unit, which turns red while what it holds isn't a number.
  const cap = page.getByTestId("fixture-cap");
  await expect(page.getByLabel("Cap")).toHaveValue("500");
  await expect(page.locator('[data-slot="input-group"]')).toContainText("$");
  await expect(page.locator('[data-slot="input-group"]')).toContainText("per month");
  await expect(cap).not.toHaveAttribute("aria-invalid");
  await cap.fill("lots");
  await expect(cap).toHaveAttribute("aria-invalid", "true");
  await expect(group).toContainText("A whole number of dollars");
  const edge = await cap.evaluate((element) => getComputedStyle(element).borderTopColor);
  await cap.fill("200");
  await expect(cap).not.toHaveAttribute("aria-invalid");
  expect(await cap.evaluate((element) => getComputedStyle(element).borderTopColor)).not.toBe(edge);

  // The segmented control.
  const period = page.getByRole("radiogroup", { name: "Period" });
  await expect(period.getByRole("radio", { name: "Month" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await period.getByRole("radio", { name: "Day" }).click();
  await expect(period.getByRole("radio", { name: "Day" })).toHaveAttribute("aria-checked", "true");
  await expect(page.locator('[data-slot="input-group"]')).toContainText("per day");

  // The meter: amber past 90%, read out as a share.
  const meter = page.getByRole("meter", { name: "Used this month" });
  await expect(meter).toHaveAttribute("aria-valuenow", "95");
  await expect(meter).toHaveAttribute("data-tone", "warning");
  const fill = await page
    .getByTestId("fixture-meter")
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(fill).not.toBe("rgba(0, 0, 0, 0)");

  // The popover hangs from its button.
  await page.getByTestId("fixture-popover-trigger").click();
  await expect(page.getByTestId("fixture-popover")).toContainText("Acme / Data");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("fixture-popover")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a page edits code, shows its changes and picks a colour, from the kit", async ({ page }) => {
  const errors = await mounted(page, "/govern/source");
  const editor = page.getByTestId("fixture-editor");
  const code = page.getByRole("textbox", { name: "Code of total.js" });
  await expect(code).toBeVisible();
  await expect(page.getByTestId("fixture-diff")).toContainText("No changes.");

  // The host's marker is on its line and listed under the editor.
  await expect(code).toHaveAttribute("aria-invalid", "true");
  await expect(editor.locator("[data-marked-line='4']")).toBeVisible();
  await editor.getByRole("button", { name: /Line 4\./ }).click();
  await expect(code).toBeFocused();

  // Typing at the line's start, Tab indents, and the diff marks the changed words.
  await page.keyboard.press("End");
  await page.keyboard.type(";");
  await page.keyboard.press("Home");
  await page.keyboard.press("Tab");
  await expect(code).toBeFocused();
  expect(await code.inputValue()).toContain("    return sum;");
  const diff = page.getByRole("region", { name: "Your changes" });
  await expect(diff.locator("del")).toContainText("return sum");
  await expect(diff.locator("ins")).toContainText("return sum;");
  await expect(diff.locator('[data-word="add"]').first()).toBeVisible();
  // Escape, then Tab, moves on from the editor.
  await code.focus();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  await expect(code).not.toBeFocused();

  // Find, from the keyboard and from the host's handle.
  await code.focus();
  await page.keyboard.press("ControlOrMeta+f");
  const find = editor.getByRole("textbox", { name: "Find" });
  await expect(find).toBeFocused();
  await find.fill("sum");
  await expect(editor.getByRole("search")).toContainText("1 of 5");
  await page.keyboard.press("Enter");
  await expect(editor.getByRole("search")).toContainText("2 of 5");
  await expect(editor.locator("[data-match='current']")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor.getByRole("search")).toHaveCount(0);
  await expect(code).toBeFocused();
  await page.getByRole("button", { name: "Find item" }).click();
  await expect(find).toHaveValue("item");
  await expect(editor.getByRole("search")).toContainText("1 of 4");

  // The colour field commits a valid code, normalised, and refuses another.
  const hex = page.getByRole("textbox", { name: "Accent", exact: true });
  await hex.fill("#C36");
  await hex.press("Enter");
  await expect(page.getByTestId("fixture-accent")).toHaveText("#cc3366");
  await expect(page.getByRole("button", { name: "#cc3366" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await hex.fill("blue");
  await hex.press("Tab");
  await expect(hex).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId("fixture-accent")).toHaveText("#cc3366");
  await hex.press("Escape");
  await expect(hex).toHaveValue("#cc3366");
  await page.getByRole("button", { name: "#2e9e5b" }).click();
  await expect(page.getByTestId("fixture-accent")).toHaveText("#2e9e5b");
  await expect(page.getByLabel(/Accent: pick a colour, now #2e9e5b/)).toBeVisible();

  await shot(page.locator("main").first(), { path: "e2e/__screenshots__/kit-source-dark.png" });
  await page.evaluate(() => window.embed?.navigate("/settings/appearance"));
  await page.getByRole("group", { name: "Mode" }).getByRole("button", { name: "light" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-mode", "light");
  await page.evaluate(() => window.embed?.navigate("/govern/source"));
  await editor.getByRole("button", { name: /Line 4\./ }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(";");
  await expect(diff.locator('[data-word="add"]')).toHaveText(";");
  await shot(page.locator("main").first(), { path: "e2e/__screenshots__/kit-source-light.png" });
  expect(errors).toEqual([]);
});

test.describe("on a phone", () => {
  // A phone is a narrow window with a touch screen as its pointer.
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test("the header names the added page and the group it is listed in", async ({ page }) => {
    const errors = await mounted(page, "/govern/limits");
    const title = page.getByTestId("phone-title");
    await expect(title.getByRole("heading")).toHaveText("Limits");
    await expect(page.getByTestId("phone-title-line")).toHaveText("Govern");
    // With the threads left out, the drawer is the app's menu, and its search is for more than them.
    await page.evaluate(() => {
      (window as unknown as Update).embed.update({ threads: "hidden" });
    });
    await expect(page.getByRole("button", { name: "Menu" })).toBeVisible();
    await page.getByTestId("phone-menu").click();
    await expect(page.getByRole("dialog", { name: "Menu" })).toBeVisible();
    await expect(page.getByTestId("phone-drawer").getByTestId("overview-search")).toContainText(
      "Search",
    );
    await expect(page.getByTestId("phone-drawer").getByTestId("overview-search")).not.toContainText(
      "Search threads",
    );
    expect(errors).toEqual([]);
  });

  test("a page that leaves its title to the header keeps its line whole, its actions under it", async ({
    page,
  }) => {
    const errors = await mounted(page, "/govern/limits");
    const line = await page.getByText("What the organisation may spend.").boundingBox();
    const action = await page.getByTestId("fixture-popover-trigger").boundingBox();
    // The line takes the page's width rather than sharing it with the action.
    expect(line?.width).toBeGreaterThan(320);
    expect(action?.y).toBeGreaterThanOrEqual((line?.y ?? 0) + (line?.height ?? 0));
    expect(errors).toEqual([]);
  });

  test("the roomy menu's foot names the person and says Settings is behind their button", async ({
    page,
  }) => {
    const errors = await mounted(page, "/govern/limits");
    await page.evaluate(() => {
      const w = window as unknown as Update & { fixtureSidebar: object };
      w.embed.update({ sidebar: w.fixtureSidebar });
    });
    await page.getByTestId("phone-menu").click();
    const you = page.getByTestId("phone-menu-you");
    await expect(you).toHaveAccessibleName("Ingrid: Settings and more");
    await expect(you).toContainText("Ingrid");
    await expect(you).toContainText("Settings");
    // The button and the New pill share the foot's one line, and neither is cut by the menu's edge.
    const foot = await page.getByTestId("phone-menu-foot").boundingBox();
    const button = await you.boundingBox();
    expect(button?.height).toBeGreaterThanOrEqual(44);
    expect((button?.x ?? 0) + (button?.width ?? 0)).toBeLessThan(
      (foot?.x ?? 0) + (foot?.width ?? 0),
    );
    await you.click();
    await expect(
      page.getByTestId("phone-menu-you-sheet").getByTestId("overview-settings"),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test("Back and a link out of Settings leave it for an added page", async ({ page }) => {
  const errors = await mounted(page, "/w/acme/govern/policies");
  await page.getByTestId("fixture-button").click();
  await expect(page).toHaveURL(/\/w\/acme\/settings\/about$/);
  // Back returns to the added page it came from, and stays there.
  await page.getByTestId("settings-back").click();
  await expect(page).toHaveURL(/\/w\/acme\/govern\/policies$/);
  await expect(page.getByTestId("fixture-policies")).toBeVisible();
  // Drawn, and a frame on: a second navigation the Back started would have landed by then.
  await frames(page);
  await expect(page).toHaveURL(/\/w\/acme\/govern\/policies$/);
  expect(errors).toEqual([]);
});

test("navigate with replace takes the current entry's place in the history", async ({ page }) => {
  const errors = await mounted(page, "/w/acme/");
  await page.getByTestId("embed-navigation").getByRole("link", { name: "Policies" }).click();
  await expect(page).toHaveURL(/\/w\/acme\/govern\/policies$/);
  await page.getByTestId("fixture-replace").click();
  await expect(page).toHaveURL(/\/w\/acme\/govern\/limits$/);
  // Back skips the page that sent the window on.
  await page.goBack();
  await expect(page).toHaveURL(/\/w\/acme\/$/);
  expect(errors).toEqual([]);
});

test("a menu taller than the window scrolls in place, its submenu too, on a desktop and a phone", async ({
  page,
}) => {
  for (const size of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    const errors = await mounted(page, "/govern/members");
    const fits = async (testId: string) => {
      const popup = page.getByTestId(testId);
      await expect(popup).toBeVisible();
      const box = (await popup.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(size.height);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      const scroll = await popup.evaluate((element) => ({
        overflow: getComputedStyle(element).overflowY,
        scrollable: element.scrollHeight > element.clientHeight,
      }));
      expect(scroll).toEqual({ overflow: "auto", scrollable: true });
      return popup;
    };
    const pageScroll = () =>
      page.evaluate(() => [document.scrollingElement?.scrollTop ?? 0, window.scrollY]);
    const before = await pageScroll();

    await page.getByTestId("fixture-long-menu").click();
    const menu = await fits("fixture-long-menu-popup");
    // The keys go where focus is: wait for it inside the popup, which takes it as it opens.
    const focusIn = (popup: typeof menu) =>
      expect
        .poll(() => popup.evaluate((element) => element.contains(document.activeElement)))
        .toBe(true);
    await focusIn(menu);
    // The last row is reached inside the menu; the page behind doesn't move.
    await page.keyboard.press("End");
    await expect(menu.getByRole("menuitem", { name: "Member 45" })).toBeInViewport();
    expect(await menu.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(await pageScroll()).toEqual(before);

    await page.keyboard.press("Home");
    await menu.getByTestId("fixture-long-submenu").hover();
    await page.keyboard.press("ArrowRight");
    const submenu = await fits("fixture-long-submenu-popup");
    await focusIn(submenu);
    await page.keyboard.press("End");
    await expect(submenu.getByRole("menuitem", { name: "Member 45" })).toBeInViewport();
    expect(await submenu.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(await pageScroll()).toEqual(before);

    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    expect(errors).toEqual([]);
  }
});

test("a page drawn with the light kit loads none of Gram's app, and looks as Gram does", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const scripts: { path: string; bytes: number }[] = [];
  page.on("response", async (response) => {
    const path = new URL(response.url()).pathname;
    if (path.endsWith(".js")) scripts.push({ path, bytes: (await response.body()).byteLength });
  });
  await page.goto("/lite.html");
  await expect(page.getByTestId("lite-title")).toBeVisible();
  // The person's stored look on <html>, with the app's own palette standing in for Gram's default.
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-palette", "host-dark");
  await expect(html).toHaveAttribute("data-mode", "dark");
  await expect(html).not.toHaveAttribute("data-theme-booting", "");
  // The page is the app's palette, and Gram's controls are drawn as Gram draws them.
  const look = await page.evaluate(() => {
    const submit = getComputedStyle(document.querySelector('[data-testid="lite-submit"]')!);
    const keep = getComputedStyle(document.querySelector('[data-testid="lite-keep"]')!);
    return {
      page: getComputedStyle(document.body).backgroundColor,
      font: getComputedStyle(document.body).fontFamily,
      button: submit.backgroundColor,
      radius: submit.borderTopLeftRadius,
      box: keep.accentColor,
    };
  });
  expect(look.page).toBe("rgb(11, 12, 13)");
  expect(look.font).toContain("Inter");
  expect(look.button).not.toBe("rgba(0, 0, 0, 0)");
  expect(look.radius).not.toBe("0px");
  expect(look.box).not.toBe("auto");
  const edge = () =>
    page.getByTestId("lite-email").evaluate((element) => getComputedStyle(element).borderColor);
  const valid = await edge();
  await page.getByTestId("lite-email").fill("not an address");
  await expect(page.getByTestId("lite-email")).toHaveAttribute("aria-invalid", "true");
  expect(await edge()).not.toBe(valid);
  // None of Gram's app came with it: a fraction of the app's code, React included.
  const total = scripts.reduce((sum, each) => sum + each.bytes, 0);
  expect(total).toBeLessThan(600_000);
  expect(errors).toEqual([]);
});

test("a light page takes the person's own palette, More contrast and motion, as Gram would", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    const seeds = {
      bg: "#0b1d3a",
      surface: "#0f2447",
      text: "#e6eefc",
      muted: "#8aa0c4",
      accent: "#4f8cff",
      accent2: "#c2a878",
      red: "#d27a6e",
      green: "#8fb58a",
      yellow: "#c2a878",
      cyan: "#7fa6b5",
    };
    localStorage.setItem(
      "gram.theme",
      JSON.stringify({
        state: {
          palette: "my-blue",
          contrast: "more",
          customPalettes: [{ id: "my-blue", name: "My blue", seeds }],
        },
        version: 1,
      }),
    );
  });
  await page.goto("/lite.html");
  await expect(page.getByTestId("lite-title")).toBeVisible();
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-palette", "my-blue");
  await expect(html).toHaveAttribute("data-contrast", "more");
  await expect(html).toHaveAttribute("data-motion", "full");
  // The palette's colours are written for the page: its own background, not the default's.
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).not.toBe(
    "rgb(11, 12, 13)",
  );
  expect(
    await page.evaluate(() => document.getElementById("gram-custom-palettes")?.textContent),
  ).toContain('[data-palette="my-blue"]');
  expect(errors).toEqual([]);
});

test("a group's heading opens its page, its chevron folds it, and its rows show marks with a status", async ({
  page,
}) => {
  const errors = await mounted(page);
  await page.evaluate(() => {
    const own = window as unknown as Update & { fixturePeopleNav: object };
    own.embed.update({ navigation: [own.fixturePeopleNav] });
  });
  const main = page.getByTestId("embed-navigation-main");
  const heading = main.getByTestId("embed-navigation-heading-link");
  const toggle = main.getByTestId("embed-navigation-toggle");
  await expect(main.getByTestId("embed-navigation-mark")).toHaveCount(2);
  await expect(main.getByRole("link", { name: /^Build bot ?, Working$/ })).toBeVisible();
  await expect(main.getByTestId("embed-navigation-mark").first()).toHaveAttribute(
    "data-status",
    "working",
  );

  await heading.click();
  await expect(page).toHaveURL(/\/govern\/people$/);
  await expect(heading).toHaveAttribute("aria-current", "page");
  await expect(main.getByTestId("embed-navigation-glide")).toBeHidden();
  await expect(main.getByTestId("embed-navigation-item")).toHaveCount(2);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(main.getByTestId("embed-navigation-item")).toHaveCount(0);
  await expect(page).toHaveURL(/\/govern\/people$/);
  await toggle.click();
  await expect(main.getByTestId("embed-navigation-item")).toHaveCount(2);

  const tree = page.getByTestId("fixture-tree");
  await expect(tree.getByTestId("fixture-person")).toHaveCount(3);
  await tree.getByRole("button", { name: "East" }).click();
  await expect(tree.getByTestId("fixture-person").filter({ visible: true })).toHaveCount(1);
  await expect(page.getByRole("img", { name: "Ada Example, Online" })).toBeVisible();
  await shot(page.locator("main").first(), { path: "e2e/__screenshots__/kit-people-dark.png" });
  expect(errors).toEqual([]);
});

test("the kit's marks, rows and tree fit a phone and both modes", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const errors = await mounted(page, "/govern/people");
  const people = async () => {
    await page.evaluate(() => {
      const own = window as unknown as Update & {
        fixturePeopleNav: object;
        fixtureSidebar: object;
      };
      own.embed.update({ sidebar: own.fixtureSidebar, navigation: [own.fixturePeopleNav] });
    });
    await expect(page.getByTestId("fixture-tree").getByTestId("fixture-person")).toHaveCount(3);
    await expect(page.getByTestId("fixture-tree").getByText("Cy Placeholder")).toBeVisible();
  };
  await people();
  await shot(page, { path: "e2e/__screenshots__/kit-people-desktop-dark.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("fixture-agent-row")).toBeVisible();
  await shot(page, { path: "e2e/__screenshots__/kit-people-phone-dark.png" });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.evaluate(() => window.embed?.navigate("/settings/appearance"));
  await page.getByRole("group", { name: "Mode" }).getByRole("button", { name: "light" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-mode", "light");
  await page.evaluate(() => window.embed?.navigate("/govern/people"));
  await people();
  await shot(page.getByTestId("embed-page"), {
    path: "e2e/__screenshots__/kit-people-page-light.png",
  });
  await shot(page, { path: "e2e/__screenshots__/kit-people-desktop-light.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("fixture-agent-row")).toBeVisible();
  const sideways = await page.evaluate(
    () => document.scrollingElement!.scrollWidth > document.scrollingElement!.clientWidth,
  );
  expect(sideways).toBe(false);
  const row = await page.getByTestId("fixture-agent-row").boundingBox();
  expect((row?.x ?? 0) + (row?.width ?? 0)).toBeLessThanOrEqual(390);
  await shot(page, { path: "e2e/__screenshots__/kit-people-phone-light.png" });
  await page.getByTestId("phone-menu").click();
  const drawer = page.getByTestId("phone-drawer");
  await expect(drawer.getByTestId("embed-navigation-heading-link")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(drawer.getByTestId("embed-navigation-mark")).toHaveCount(2);
  await shot(page, { path: "e2e/__screenshots__/kit-people-menu-light.png" });
  expect(errors).toEqual([]);
});
