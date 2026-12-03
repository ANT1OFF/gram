// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Settings } from "lucide-react";
import { afterEach, expect, it, vi } from "vitest";

import { TooltipProvider } from "./tooltip";
import { Button, buttonVariants, PENDING_SHOWN_AFTER_MS } from "./button";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("gives every icon button a 28 px square, a row glyph at 16 px and a toolbar glyph at 18 px", () => {
  for (const size of ["icon-xs", "icon-sm"] as const) {
    expect(buttonVariants({ size })).toMatch(/\bsize-7\b/);
  }
  expect(buttonVariants({ size: "icon-xs" })).toContain(
    "[&_svg:not([class*='size-'])]:size-icon-row",
  );
  expect(buttonVariants({ size: "icon-sm" })).toContain(
    "[&_svg:not([class*='size-'])]:size-icon-bar",
  );
  // Icon sizes come from the tokens, never a raw step.
  for (const size of ["icon-xs", "icon-sm", "xs", "sm", "default"] as const) {
    expect(buttonVariants({ size })).not.toMatch(/svg[^\s]*\]:size-\d/);
  }
});

it("shows an icon button's title as its tooltip at once, not as a native title", async () => {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <Button size="icon-sm" variant="ghost" aria-label="Settings" title="Settings (⌘,)">
        <Settings />
      </Button>
    </TooltipProvider>,
  );
  const button = screen.getByRole("button", { name: "Settings" });
  expect(button.getAttribute("title")).toBeNull();
  await user.hover(button);
  expect((await screen.findByText("Settings (⌘,)")).textContent).toBe("Settings (⌘,)");
});

it("keeps a native title on a button with words", () => {
  render(
    <Button size="sm" title="Opens the PR">
      Open
    </Button>,
  );
  expect(screen.getByRole("button", { name: "Open" }).getAttribute("title")).toBe("Opens the PR");
});

it("disables a pending button at once and says its pending words only once the action is slow", () => {
  vi.useFakeTimers();
  const view = render(
    <Button pending={false} pendingLabel="Adding…">
      Add server
    </Button>,
  );
  const button = screen.getByRole("button");
  const shown = () =>
    [...button.querySelectorAll("[data-slot=button-labels] > span")]
      .filter((label) => !label.classList.contains("invisible"))
      .map((label) => label.textContent);
  expect(button.hasAttribute("disabled")).toBe(false);
  expect(shown()).toEqual(["Add server"]);

  view.rerender(
    <Button pending pendingLabel="Adding…">
      Add server
    </Button>,
  );
  expect(button.getAttribute("aria-disabled") ?? button.getAttribute("disabled")).not.toBeNull();
  expect(button.getAttribute("aria-busy")).toBe("true");
  act(() => {
    vi.advanceTimersByTime(PENDING_SHOWN_AFTER_MS - 1);
  });
  expect(shown()).toEqual(["Add server"]);
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(shown()).toEqual(["Adding…"]);

  // Done: the label is back at once, and a fast action after it never shows the words.
  view.rerender(
    <Button pending={false} pendingLabel="Adding…">
      Add server
    </Button>,
  );
  expect(shown()).toEqual(["Add server"]);
  view.rerender(
    <Button pending pendingLabel="Adding…">
      Add server
    </Button>,
  );
  act(() => {
    vi.advanceTimersByTime(PENDING_SHOWN_AFTER_MS / 2);
  });
  view.rerender(
    <Button pending={false} pendingLabel="Adding…">
      Add server
    </Button>,
  );
  act(() => {
    vi.advanceTimersByTime(PENDING_SHOWN_AFTER_MS);
  });
  expect(shown()).toEqual(["Add server"]);
});

const visibleLabels = (button: HTMLElement) =>
  [...button.querySelectorAll("[data-slot=button-labels] > span")]
    .filter((label) => !label.classList.contains("invisible"))
    .map((label) => label.textContent);

it("keeps the label it had as its action starts, though the words behind it change", () => {
  vi.useFakeTimers();
  const view = render(
    <Button pending={false} pendingLabel="Stopping…">
      End 2 agent sessions
    </Button>,
  );
  const button = screen.getByRole("button");
  // The action clears its confirmation as it starts: the label would shrink to "Stop now".
  view.rerender(
    <Button pending pendingLabel="Stopping…">
      Stop now
    </Button>,
  );
  expect(visibleLabels(button)).toEqual(["End 2 agent sessions"]);
  act(() => {
    vi.advanceTimersByTime(PENDING_SHOWN_AFTER_MS);
  });
  expect(visibleLabels(button)).toEqual(["Stopping…"]);
  view.rerender(
    <Button pending={false} pendingLabel="Stopping…">
      Stop now
    </Button>,
  );
  expect(visibleLabels(button)).toEqual(["Stop now"]);
});

it("says its pending words with a render element's own label, and stays busy whatever aria-busy says", () => {
  vi.useFakeTimers();
  render(
    <Button pending pendingLabel="Saving…" aria-busy={false} render={<button>Save</button>} />,
  );
  const button = screen.getByRole("button");
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(visibleLabels(button)).toEqual(["Save"]);
  act(() => {
    vi.advanceTimersByTime(PENDING_SHOWN_AFTER_MS);
  });
  expect(visibleLabels(button)).toEqual(["Saving…"]);
});

it("runs nothing on a click while pending, and keeps its focus", async () => {
  const onClick = vi.fn();
  const view = render(
    <Button pending={false} pendingLabel="Adding…" onClick={onClick}>
      Add server
    </Button>,
  );
  const button = screen.getByRole("button", { name: "Add server" });
  button.focus();
  view.rerender(
    <Button pending pendingLabel="Adding…" onClick={onClick}>
      Add server
    </Button>,
  );
  expect(document.activeElement).toBe(button);
  await userEvent.setup().click(button);
  expect(onClick).not.toHaveBeenCalled();
});

it("guards a render element's own click and busy state while pending", async () => {
  const save = vi.fn();
  const view = render(
    <Button
      pending
      pendingLabel="Saving…"
      render={
        <button type="button" aria-busy={false} onClick={save}>
          Save
        </button>
      }
    />,
  );
  const button = screen.getByRole("button");
  expect(button.getAttribute("aria-busy")).toBe("true");
  await userEvent.setup().click(button);
  expect(save).not.toHaveBeenCalled();
  // Done, its own click is back.
  view.rerender(
    <Button
      pending={false}
      pendingLabel="Saving…"
      render={
        <button type="button" onClick={save}>
          Save
        </button>
      }
    />,
  );
  await userEvent.setup().click(screen.getByRole("button"));
  expect(save).toHaveBeenCalledTimes(1);
});
