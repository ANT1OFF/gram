// @vitest-environment happy-dom
// The main pane of a hosted workspace: the page tells main only where the pane's box is and which
// workspace it shows, hides the view while one of its own overlays crosses that box, and hides it
// once the page is elsewhere.
import type { HostedDeviceView } from "@gram/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HostedPanePage } from "./hosted-pane";
import { paneCovered } from "./hosted-pane-cover";

const ORIGIN = "https://gram.example.com";

const VIEW: HostedDeviceView = {
  servers: [
    {
      origin: ORIGIN,
      name: "Example Co",
      signedIn: true,
      paused: false,
      sidebar: true,
      panes: true,
      workspaces: [
        {
          id: "w1",
          name: "platform",
          organisation: "Example Co",
          policy: "off",
          lending: "off",
          readOnly: false,
          folders: [],
          connected: false,
        },
      ],
    },
  ],
};

const boxed = (element: Element, left: number, top: number, width: number, height: number) => {
  element.getBoundingClientRect = () =>
    ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
};

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  delete (window as { gram?: unknown }).gram;
});

describe("paneCovered", () => {
  it("is covered by a menu or dialog that crosses the pane, not by one beside it", () => {
    const pane = document.createElement("section");
    boxed(pane, 260, 40, 700, 600);
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.append(pane, menu);
    boxed(menu, 10, 100, 200, 200);
    expect(paneCovered(document, pane)).toBe(false);
    boxed(menu, 200, 100, 200, 200);
    expect(paneCovered(document, pane)).toBe(true);
    menu.remove();
    const toast = document.createElement("div");
    const dock = document.createElement("div");
    dock.dataset["testid"] = "toast-dock";
    dock.append(toast);
    document.body.append(dock);
    boxed(toast, 600, 50, 300, 60);
    expect(paneCovered(document, pane)).toBe(true);
  });
});

describe("the hosted pane", () => {
  // happy-dom lays nothing out: the pane's box is one a window would give it.
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return (
        this.dataset["testid"] === "hosted-pane"
          ? { left: 260, top: 40, width: 700, height: 600, right: 960, bottom: 640 }
          : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }
      ) as DOMRect;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("shows the view over its box, hides it for an overlay and as the page leaves", async () => {
    const showPane = vi.fn(async () => ({ ok: true as const }));
    const hidePane = vi.fn(async () => undefined);
    (window as { gram?: unknown }).gram = {
      hostedDevice: {
        state: async () => VIEW,
        onChange: () => () => undefined,
        showPane,
        hidePane,
      },
    };
    const history = createMemoryHistory({ initialEntries: ["/"] });
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => <HostedPanePage search={{ origin: ORIGIN, workspace: "w1" }} />,
      }),
      history,
    });
    const shown = render(<RouterProvider router={router} />);
    const pane = await screen.findByTestId("hosted-pane");
    await vi.waitFor(() => expect(showPane).toHaveBeenCalled());
    expect(showPane).toHaveBeenLastCalledWith(ORIGIN, "w1", {
      x: 260,
      y: 40,
      width: 700,
      height: 600,
    });
    expect(pane.isConnected).toBe(true);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    boxed(dialog, 400, 100, 400, 300);
    await act(async () => {
      document.body.append(dialog);
    });
    await vi.waitFor(() => expect(hidePane).toHaveBeenCalledTimes(1));
    await act(async () => {
      dialog.remove();
    });
    await vi.waitFor(() =>
      expect(showPane).toHaveBeenLastCalledWith(ORIGIN, "w1", {
        x: 260,
        y: 40,
        width: 700,
        height: 600,
      }),
    );
    shown.unmount();
    expect(hidePane).toHaveBeenCalledTimes(2);
  });

  it("says a server it can't show, without asking main for a view", async () => {
    const showPane = vi.fn(async () => ({ ok: true as const }));
    (window as { gram?: unknown }).gram = {
      hostedDevice: {
        state: async () => ({
          servers: [{ ...VIEW.servers[0]!, signedIn: false }],
        }),
        onChange: () => () => undefined,
        showPane,
      },
    };
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => <HostedPanePage search={{ origin: ORIGIN, workspace: "w1" }} />,
      }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);
    await screen.findByTestId("hosted-pane-signed-out");
    expect(showPane).not.toHaveBeenCalled();
  });

  it("hides the view while its box has no room, and shows it again once it has", async () => {
    const showPane = vi.fn(async () => ({ ok: true as const }));
    const hidePane = vi.fn(async () => undefined);
    (window as { gram?: unknown }).gram = {
      hostedDevice: {
        state: async () => VIEW,
        onChange: () => () => undefined,
        showPane,
        hidePane,
      },
    };
    vi.restoreAllMocks();
    let room = 0;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => ({ left: 0, top: 0, width: room, height: room, right: room, bottom: room }) as DOMRect,
    );
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => <HostedPanePage search={{ origin: ORIGIN, workspace: "w1" }} />,
      }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);
    await screen.findByTestId("hosted-pane");
    await vi.waitFor(() => expect(hidePane).toHaveBeenCalled());
    expect(showPane).not.toHaveBeenCalled();
    room = 400;
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
    });
    await vi.waitFor(() => expect(showPane).toHaveBeenCalled());
    expect(screen.getByTestId("hosted-pane")).toBeTruthy();
  });
});
