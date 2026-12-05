// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HostThreadNotice } from "./host-thread-notice";
import {
  clearThreadNotice,
  clearThreadNotices,
  NOTICE_TEXT_MAX,
  plainLine,
  setThreadNotice,
  useThreadNotices,
} from "./thread-notice";

afterEach(() => {
  cleanup();
  clearThreadNotices();
});

const notice = () => screen.queryByTestId("host-thread-notice");
const shown = () => screen.findByTestId("host-thread-notice");

describe("plainLine", () => {
  it("keeps one line of plain text, without control or direction-override characters", () => {
    const override = String.fromCharCode(0x202e);
    const bell = String.fromCharCode(7);
    expect(plainLine(`Fix ${override}it${bell}\n\n now  <b>please</b>`, 100)).toBe(
      "Fix it now <b>please</b>",
    );
    expect(plainLine({ toString: () => "object" }, 100)).toBe("");
  });

  it("cuts long text to its bound with an ellipsis, never inside a character", () => {
    const cut = plainLine("😀".repeat(NOTICE_TEXT_MAX + 5), NOTICE_TEXT_MAX);
    expect(Array.from(cut)).toHaveLength(NOTICE_TEXT_MAX);
    expect(cut.endsWith("😀…")).toBe(true);
  });
});

describe("HostThreadNotice", () => {
  it("draws nothing without a notice, and only its own thread's", async () => {
    const { container } = render(<HostThreadNotice threadId="t-1" />);
    expect(container.innerHTML).toBe("");
    act(() => setThreadNotice("t-2", { text: "Elsewhere" }));
    expect(container.innerHTML).toBe("");
    act(() => setThreadNotice("t-1", { text: "Here" }));
    expect((await shown()).textContent).toContain("Here");
  });

  it("replaces, clears, and keeps markup as text", async () => {
    render(<HostThreadNotice threadId="t-1" />);
    act(() => setThreadNotice("t-1", { text: "<img src=x onerror=alert(1)>First" }));
    expect((await shown()).querySelector("img")).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("<img src=x onerror=alert(1)>First"),
    );
    act(() => setThreadNotice("t-1", { text: "Second", detail: "More", tone: "needs-attention" }));
    expect(notice()!.dataset["tone"]).toBe("needs-attention");
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Second More"));
    act(() => clearThreadNotice("t-1"));
    expect(notice()).toBeNull();
  });

  it("calls the action, and reports a dismissal but not a clear", async () => {
    const run = vi.fn();
    const onDismiss = vi.fn();
    render(<HostThreadNotice threadId="t-1" />);
    act(() => setThreadNotice("t-1", { text: "Fix it", action: { label: "Fix", run }, onDismiss }));
    await shown();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Fix" }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(notice()).not.toBeNull();

    act(() => clearThreadNotice("t-1"));
    expect(onDismiss).not.toHaveBeenCalled();

    act(() => setThreadNotice("t-1", { text: "Fix it", dismissible: true, onDismiss }));
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(notice()).toBeNull();
    expect(useThreadNotices.getState().byThread.has("t-1")).toBe(false);
  });

  it("shows no notice without text, and no action without a callback", async () => {
    render(<HostThreadNotice threadId="t-1" />);
    act(() => setThreadNotice("t-1", { text: "   " }));
    expect(notice()).toBeNull();
    act(() =>
      setThreadNotice("t-1", {
        text: "Hi",
        action: { label: "Go", run: "javascript:alert(1)" as unknown as () => void },
      }),
    );
    await shown();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is announced once: a view opened again on the same notice stays quiet", async () => {
    act(() => setThreadNotice("t-1", { text: "Once" }));
    const first = render(<HostThreadNotice threadId="t-1" />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Once"));
    expect(screen.getByRole("status").getAttribute("aria-live")).toBe("polite");
    first.unmount();
    render(<HostThreadNotice threadId="t-1" />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Once"));
    expect(screen.getByRole("status").getAttribute("aria-live")).toBe("off");
  });
});
