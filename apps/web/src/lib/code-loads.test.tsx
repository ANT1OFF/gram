// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MissingCodeNotice } from "@/shell/missing-code-notice";

import { retryUntilLoaded, useMissingCode } from "./code-loads";
import { lazyPart } from "./lazy-part";

/** The page the server gives now, by the entry file it names; `undefined` when it doesn't answer. */
let served: string | undefined;
const pageOf = (entry: string) => `<html><script type="module" src="${entry}"></script></html>`;
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  served = "/assets/index-old.js";
  // A connected script with an address would be fetched, so the page's own entry is only described.
  vi.spyOn(document, "querySelectorAll").mockImplementation((query) =>
    query.startsWith("script")
      ? ([{ getAttribute: () => "/assets/index-old.js" }] as unknown as NodeListOf<Element>)
      : Document.prototype.querySelectorAll.call(document, query),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      if (served === undefined) throw new TypeError("Failed to fetch");
      return new Response(pageOf(served));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useMissingCode.setState({ missing: undefined });
});

const gone = () => Promise.reject(new Error("chunk gone"));

describe("a lazily loaded part that fails", () => {
  it("comes back by itself once its file does", async () => {
    const load = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error("chunk gone"));
    load.mockResolvedValue("body");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const part = lazyPart(load);
    const { result } = renderHook(() => part.useModule(true));
    await wait(0);
    expect(result.current).toBeUndefined();
    await wait(1_000);
    expect(result.current).toBe("body");
    expect(useMissingCode.getState().missing).toBeUndefined();
  });

  it("is tried again as the window regains focus, and no more once nobody wants it", async () => {
    const load = vi.fn(gone);
    const stop = retryUntilLoaded(load);
    window.dispatchEvent(new Event("focus"));
    await wait(0);
    expect(load).toHaveBeenCalledTimes(1);
    stop();
    window.dispatchEvent(new Event("focus"));
    await wait(120_000);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe("MissingCodeNotice", () => {
  it("offers a reload when the server has another release, whichever file failed", async () => {
    render(<MissingCodeNotice />);
    served = "/assets/index-new.js";
    window.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
    await wait(0);
    expect(screen.getByTestId("missing-code-notice").textContent).toContain("newer version");
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("waits for a few tries on the same release, and goes when one works", async () => {
    render(<MissingCodeNotice />);
    let there = false;
    const stop = retryUntilLoaded(() => (there ? Promise.resolve() : gone()));
    await wait(6_000);
    expect(screen.queryByTestId("missing-code-notice")).toBeNull();
    await wait(15_000);
    expect(screen.getByTestId("missing-code-notice").textContent).not.toContain("newer version");
    there = true;
    await wait(60_000);
    expect(screen.queryByTestId("missing-code-notice")).toBeNull();
    stop();
  });

  it("says nothing while the server doesn't answer: a reload would lose the page", async () => {
    render(<MissingCodeNotice />);
    served = undefined;
    const stop = retryUntilLoaded(gone);
    await wait(200_000);
    expect(screen.queryByTestId("missing-code-notice")).toBeNull();
    stop();
  });
});
