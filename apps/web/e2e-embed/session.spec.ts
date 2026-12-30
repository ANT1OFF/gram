import { DEFAULT_SETTINGS } from "@gram/contracts";
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";

// A synthetic cell speaking the real RPC wire to the built package. Authentication stays at
// the host's HTTP boundary; the refresh callback never supplies a credential to Gram.
const fakeCell = async (
  page: Page,
  {
    accepts = () => true,
    opened = () => {},
    subscribed = () => {},
  }: {
    accepts?: () => boolean;
    opened?: (ws: WebSocketRoute) => void;
    subscribed?: () => void;
  },
) => {
  await page.routeWebSocket("**/cell/ws", async (ws) => {
    opened(ws);
    if (!accepts()) {
      await ws.close({ code: 1008 });
      return;
    }
    const send = (value: unknown) => ws.send(JSON.stringify(value));
    ws.onMessage((data) => {
      const frame = JSON.parse(String(data));
      const success = (value: unknown) =>
        send({ _tag: "Exit", requestId: frame.id, exit: { _tag: "Success", value } });
      if (frame._tag === "Ping") {
        send({ _tag: "Pong" });
        return;
      }
      if (frame._tag !== "Request") return;
      switch (frame.tag) {
        case "settings.get":
          success({ ...DEFAULT_SETTINGS, hosting: { enabled: true } });
          break;
        case "events.subscribe":
        case "events.subscribeInParts":
          subscribed();
          send({
            _tag: "Chunk",
            requestId: frame.id,
            values: [{ type: "threads.snapshot", threads: [] }],
          });
          break;
        case "windows.watch":
          send({ _tag: "Chunk", requestId: frame.id, values: [{ windows: [] }] });
          break;
        case "windows.report":
          success(undefined);
          break;
        // The host's page needs no other data; incidental shell queries return empty lists.
        default:
          success([]);
      }
    });
  });
};

test("an embedded session renews after a rejected reconnect, preserving its page", async ({
  page,
}) => {
  let socket: WebSocketRoute | undefined;
  let accepting = true;
  let renewals = 0;
  let subscriptions = 0;
  await page.route("**/cell/?boot=0", (route) => route.fulfill({ status: accepting ? 200 : 401 }));
  await page.route("**/renew", async (route) => {
    renewals++;
    accepting = true;
    await route.fulfill({ status: 200 });
  });
  await fakeCell(page, {
    accepts: () => accepting,
    opened: (ws) => {
      socket = ws;
    },
    subscribed: () => {
      subscriptions++;
    },
  });
  await page.goto("/w/acme/govern/limits?session-test");
  const draft = page.getByTestId("fixture-cap");
  await draft.fill("321");
  const address = page.url();
  await expect.poll(() => subscriptions).toBeGreaterThan(0);
  const before = subscriptions;
  accepting = false;
  await socket!.close({ code: 1012, reason: "synthetic router rollout" });
  await expect.poll(() => renewals).toBe(1);
  await expect.poll(() => subscriptions).toBeGreaterThan(before);
  await expect(page.getByTestId("connection-banner")).toHaveCount(0);
  await expect(page.getByTestId("session-expired")).toHaveCount(0);
  await expect(draft).toHaveValue("321");
  await expect(page).toHaveURL(address);
});

test("a thread open when the app is taken off the page answers once it is mounted again", async ({
  page,
}) => {
  await page.goto("/t/t-flaky");
  const said = page.getByTestId("message-user");
  await expect(said.first()).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.dataset["witness"] = "same page";
    window.embed!.unmount();
  });
  await expect(page.getByTestId("app-shell")).toHaveCount(0);
  await page.evaluate(() => window.embedMount!());
  await expect(said.first()).toBeVisible();

  const composer = page.getByLabel("Message", { exact: true });
  await composer.fill("Said after mounting again");
  await composer.press("Enter");
  await expect(said.filter({ hasText: "Said after mounting again" })).toBeVisible();
  await expect(page.getByTestId("message-assistant").last()).toContainText("The test passes");
  await expect(page.locator("html")).toHaveAttribute("data-witness", "same page");
});

test("taken off the page it closes its connection, and mounts again where it was without loading", async ({
  page,
}) => {
  let opens = 0;
  const open = new Set<WebSocketRoute>();
  let subscriptions = 0;
  await page.route("**/cell/?boot=0", (route) => route.fulfill({ status: 200 }));
  await fakeCell(page, {
    opened: (ws) => {
      opens++;
      open.add(ws);
      ws.onClose(() => {
        open.delete(ws);
      });
    },
    subscribed: () => {
      subscriptions++;
    },
  });
  await page.clock.install();
  await page.addInitScript(() => Object.assign(window, { ownPush: window.history.pushState }));
  await page.goto("/w/acme/govern/limits?session-test");
  await expect(page.getByTestId("fixture-cap")).toBeVisible();
  await expect.poll(() => subscriptions).toBeGreaterThan(0);
  await page.evaluate(() => {
    document.documentElement.dataset["witness"] = "same page";
  });

  for (const round of [1, 2]) {
    await page.evaluate(() => window.embed!.unmount());
    await expect(page.getByTestId("app-shell")).toHaveCount(0);
    await expect.poll(() => open.size).toBe(0);
    // The address is the page's own again: the app that left no longer hears it change.
    expect(
      await page.evaluate(
        () => window.history.pushState === (window as unknown as { ownPush: unknown }).ownPush,
      ),
    ).toBe(true);
    const before = { opens, subscriptions };
    await page.clock.runFor(60_000);
    expect(opens, `redials after unmount ${round}`).toBe(before.opens);
    // Your own pages take the address meanwhile; mounted again it opens on the one there now.
    const path = round === 1 ? "/w/acme/govern/members" : "/w/acme/govern/limits";
    await page.evaluate(async (to) => {
      window.history.pushState({}, "", `${to}?session-test`);
      await window.embedMount!();
    }, path);
    await expect(page.locator(`[data-testid="embed-page"]`)).toHaveAttribute(
      "data-path",
      path.replace("/w/acme", ""),
    );
    await expect.poll(() => subscriptions).toBeGreaterThan(before.subscriptions);
    await expect.poll(() => open.size).toBe(1);
  }
  await expect(page.locator("html")).toHaveAttribute("data-witness", "same page");
  await expect(page.locator("html")).not.toHaveAttribute("data-embed-error", /.*/);
});
