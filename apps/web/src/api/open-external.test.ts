// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { EMPTY_SHELL, useEmbedShell } from "@/embed/store";

import { openContentUrl, openExternalUrl } from "./open-external";
import type { Api } from "./types";

const api = () =>
  ({ openExternal: vi.fn(async () => undefined) }) as unknown as Api & {
    openExternal: ReturnType<typeof vi.fn>;
  };

afterEach(() => {
  Reflect.deleteProperty(window, "gram");
  useEmbedShell.setState(EMPTY_SHELL);
  vi.restoreAllMocks();
});

describe("openExternalUrl", () => {
  it("asks the server's opener when the server is the person's own", async () => {
    const server = api();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await openExternalUrl(server, "https://github.com/acme/app/pull/1");
    expect(server.openExternal).toHaveBeenCalledWith("https://github.com/acme/app/pull/1");
    expect(open).not.toHaveBeenCalled();
  });

  it("opens a new tab when the server is hosted, where its opener shows the person nothing", async () => {
    useEmbedShell.setState({ hosted: true });
    const server = api();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await openExternalUrl(server, "https://github.com/acme/app/pull/1");
    expect(open).toHaveBeenCalledWith(
      "https://github.com/acme/app/pull/1",
      "_blank",
      "noopener,noreferrer",
    );
    expect(server.openExternal).not.toHaveBeenCalled();
  });

  it("opens only http(s) links in a tab", async () => {
    useEmbedShell.setState({ hosted: true });
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await openExternalUrl(api(), "javascript:alert(1)");
    expect(open).not.toHaveBeenCalled();
  });
});

describe("in the desktop companion's window", () => {
  it("opens a link as a new window, which the shell hands to its link gate, not the app's channel", async () => {
    const bridgeOpen = vi.fn(() => Promise.reject(new Error("untrusted sender")));
    Object.assign(window, { gram: { openExternal: bridgeOpen, companion: { isWindow: true } } });
    const server = api();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await openContentUrl(server, "https://linear.app/acme/issue/A-1");
    await openExternalUrl(server, "https://github.com/acme/app/pull/1");
    expect(open.mock.calls.map(([url]) => url)).toEqual([
      "https://linear.app/acme/issue/A-1",
      "https://github.com/acme/app/pull/1",
    ]);
    expect(bridgeOpen).not.toHaveBeenCalled();
    expect(server.openExternal).not.toHaveBeenCalled();
  });
});
