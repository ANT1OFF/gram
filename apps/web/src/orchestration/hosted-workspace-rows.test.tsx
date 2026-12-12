// @vitest-environment happy-dom
import type { HostedDeviceView } from "@gram/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HostedWorkspaceRows, hostedRowsOf } from "./hosted-workspace-rows";

type Server = HostedDeviceView["servers"][number];

const workspace = (id: string, name: string): Server["workspaces"][number] => ({
  id,
  name,
  organisation: "Example Co",
  policy: "off",
  lending: "off",
  readOnly: false,
  folders: [],
  connected: false,
});

const server = (over: Partial<Server>): Server => ({
  origin: "https://gram.example.com",
  name: "Example Co",
  signedIn: true,
  paused: false,
  sidebar: true,
  workspaces: [workspace("w1", "platform"), workspace("w2", "billing-api")],
  ...over,
});

const view = (...servers: Server[]): HostedDeviceView => ({ servers });

afterEach(() => {
  cleanup();
  delete (window as { gram?: unknown }).gram;
});

describe("hosted workspaces in the sidebar", () => {
  it("lists only servers shown in the sidebar, none from a shell that doesn't say", () => {
    expect(hostedRowsOf(view(server({})))).toHaveLength(2);
    expect(hostedRowsOf(view(server({ sidebar: false })))).toEqual([]);
    const { sidebar: _unsaid, ...older } = server({});
    expect(hostedRowsOf(view(older))).toEqual([]);
    expect(hostedRowsOf(null)).toEqual([]);
  });

  it("keeps the names last listed while the server can't be listed, and says why", () => {
    const listed = [{ id: "w1", name: "platform" }];
    expect(
      hostedRowsOf(view(server({ workspaces: [], listed, problem: "The server didn't answer." }))),
    ).toEqual([
      {
        origin: "https://gram.example.com",
        server: "Example Co",
        id: "w1",
        name: "platform",
        state: "unreachable",
        problem: "The server didn't answer.",
      },
    ]);
    expect(hostedRowsOf(view(server({ signedIn: false })))[0]?.state).toBe("signed out");
    // A sign-in the server ended says so beside its words, not that the server can't be reached.
    expect(
      hostedRowsOf(
        view(
          server({
            signedIn: false,
            ended: true,
            problem: "The server ended the sign-in. Sign in again.",
          }),
        ),
      )[0]?.state,
    ).toBe("signed out");
  });

  it("opens a row in the server's own window, and a signed-out one in Settings instead", async () => {
    const openSite = vi.fn(async () => ({ ok: true as const }));
    (window as { gram?: unknown }).gram = { hostedDevice: { openSite } };
    const rows = [
      ...hostedRowsOf(view(server({}))),
      ...hostedRowsOf(
        view(server({ origin: "https://other.example.com", name: "Other", signedIn: false })),
      ),
    ];
    const history = createMemoryHistory({ initialEntries: ["/"] });
    const router = createRouter({
      routeTree: createRootRoute({ component: () => <HostedWorkspaceRows rows={rows} /> }),
      history,
    });
    render(<RouterProvider router={router} />);
    const buttons = await screen.findAllByTestId("overview-hosted-workspace-row");
    await userEvent.click(buttons[0]!);
    expect(openSite).toHaveBeenCalledWith("https://gram.example.com", "w1");
    await userEvent.click(buttons[2]!);
    expect(openSite).toHaveBeenCalledTimes(1);
    expect(history.location.pathname).toBe("/settings/hosted-servers");
  });

  it("opens a row in the main pane where the server shows one, and its own window from the menu", async () => {
    const openSite = vi.fn(async () => ({ ok: true as const }));
    const showPane = vi.fn(async () => ({ ok: true as const }));
    (window as { gram?: unknown }).gram = { hostedDevice: { openSite, showPane } };
    const rows = hostedRowsOf(view(server({ panes: true })));
    const history = createMemoryHistory({ initialEntries: ["/"] });
    const router = createRouter({
      routeTree: createRootRoute({ component: () => <HostedWorkspaceRows rows={rows} /> }),
      history,
    });
    render(<RouterProvider router={router} />);
    const buttons = await screen.findAllByTestId("overview-hosted-workspace-row");
    await userEvent.click(buttons[0]!);
    expect(openSite).not.toHaveBeenCalled();
    expect(history.location.pathname).toBe("/hosted");
    expect(router.state.location.search).toEqual({
      origin: "https://gram.example.com",
      workspace: "w1",
    });
    await vi.waitFor(() => expect(buttons[0]?.getAttribute("aria-current")).toBe("page"));
    expect(buttons[1]?.getAttribute("aria-current")).toBeNull();
    fireEvent.contextMenu(buttons[1]!);
    await userEvent.click(await screen.findByTestId("overview-hosted-own-window"));
    expect(openSite).toHaveBeenCalledWith("https://gram.example.com", "w2");
  });

  it("opens its own window where the server shows no pane, or the shell can't draw one", async () => {
    const openSite = vi.fn(async () => ({ ok: true as const }));
    (window as { gram?: unknown }).gram = { hostedDevice: { openSite } };
    const rows = hostedRowsOf(view(server({ panes: true })));
    const history = createMemoryHistory({ initialEntries: ["/"] });
    const router = createRouter({
      routeTree: createRootRoute({ component: () => <HostedWorkspaceRows rows={rows} /> }),
      history,
    });
    render(<RouterProvider router={router} />);
    await userEvent.click((await screen.findAllByTestId("overview-hosted-workspace-row"))[0]!);
    expect(openSite).toHaveBeenCalledWith("https://gram.example.com", "w1");
    expect(history.location.pathname).toBe("/");
  });
});
