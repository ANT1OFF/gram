// @vitest-environment happy-dom
import { DEFAULT_SETTINGS, InvalidState, type ThreadId } from "@gram/contracts";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMockApi } from "@/api/mock";
import { MOCK_SESSION_EXPIRED_KEY } from "@/api/mock-overrides";
import { renderInRouter } from "@/panels/test-utils";
import { useDiffCommentsStore, type DiffComment } from "@/stores/diff-comments";
import { useServerSettings } from "@/settings-sync/store";
import { useDraftStore } from "@/stores/drafts";
import { useSuggestionsStore } from "@/stores/suggestions";
import { useThreadsStore } from "@/stores/threads";

import { Composer } from "./composer";

const THREAD = "t-steer" as ThreadId;

const setup = async ({
  steers = true,
  interrupts = true,
  status = "running",
  missing = false,
}: {
  steers?: boolean;
  interrupts?: boolean;
  status?: "running" | "needsApproval" | "needsInput";
  /** Its folder reads missing (`GitState.missing`). */
  missing?: boolean;
} = {}) => {
  // Invented provider/CLI discovery and an explicitly accepted synthetic session, never host auth.
  sessionStorage.setItem(MOCK_SESSION_EXPIRED_KEY, "0");
  useThreadsStore.setState({
    byId: {
      [THREAD]: {
        status,
        capabilities: { steer: steers, steerInterrupt: steers && interrupts },
        thread: { id: THREAD, checkout: { path: "/work/repo" } },
        ...(missing ? { git: { repo: true, worktree: true, missing: true } } : {}),
      },
    } as never,
  });
  const api = createMockApi({ speed: 0, autoplay: false, agents: ["claude"], persist: false });
  const steer = vi.spyOn(api, "steer").mockResolvedValue(undefined);
  const view = await renderInRouter(<Composer threadId={THREAD} focused />, {
    api,
    path: `/t/${THREAD}`,
  });
  const textarea = screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" });
  return { api, steer, textarea, unmount: view.unmount };
};

// While a turn takes input, the delivery button beside Stop steers: after the tool calls under way.
const steerNow = () => fireEvent.click(screen.getByRole("button", { name: "Steer" }));

afterEach(() => {
  cleanup();
  useThreadsStore.setState({ byId: {} });
  useDraftStore.setState({ text: {} });
  useDiffCommentsStore.setState({ byThread: {} });
});

// Observe the scheduled callback actually running, rather than React ignoring an update to a
// removed component. Unrelated animation/query timers don't count as hint expiry.
const observeExpiry = () => {
  vi.useFakeTimers();
  const schedule = globalThis.setTimeout;
  const expired = vi.fn();
  const timers = vi
    .spyOn(globalThis, "setTimeout")
    .mockImplementation((callback, delay, ...args) => {
      if (delay !== 2500) return schedule(callback, delay, ...args);
      return schedule(() => {
        expired();
        callback(...args);
      }, delay);
    });
  return { expired, timers };
};

describe("Composer hint lifetime", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps a replacement hint for its full duration, then expires it once", async () => {
    const { expired } = observeExpiry();
    const { steer, textarea } = await setup();
    fireEvent.change(textarea, { target: { value: "first direction" } });
    await act(async () => steerNow());
    expect(screen.getByText("Steering…")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByText("Steering…")).toBeTruthy();

    steer.mockRejectedValueOnce(new Error("turn finished"));
    fireEvent.change(textarea, { target: { value: "second direction" } });
    await act(async () => steerNow());
    expect(screen.queryByText("Steering…")).toBeNull();
    expect(screen.getByText("Couldn't steer: turn finished")).toBeTruthy();
    expect(textarea.value).toBe("second direction");
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(expired).not.toHaveBeenCalled();
    expect(screen.getByText("Couldn't steer: turn finished")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(screen.getByText("Couldn't steer: turn finished")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText("Couldn't steer: turn finished")).toBeNull();
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it("cancels pending hint expiry when the composer unmounts", async () => {
    const { expired, timers } = observeExpiry();
    const { textarea, unmount } = await setup();
    fireEvent.change(textarea, { target: { value: "use vitest" } });
    await act(async () => steerNow());
    expect(screen.getByText("Steering…")).toBeTruthy();
    expect(timers.mock.calls.filter(([, delay]) => delay === 2500)).toHaveLength(1);
    unmount();
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(expired).not.toHaveBeenCalled();
  });

  it("creates no hint timer when an in-flight steer finishes after unmount", async () => {
    const { expired, timers } = observeExpiry();
    const { steer, textarea, unmount } = await setup();
    const inFlight = Promise.withResolvers<void>();
    steer.mockReturnValueOnce(inFlight.promise);
    fireEvent.change(textarea, { target: { value: "use vitest" } });
    await act(async () => steerNow());
    expect(steer).toHaveBeenCalledWith(THREAD, { text: "use vitest" });
    expect(screen.queryByText("Steering…")).toBeNull();
    unmount();
    await act(async () => inFlight.resolve());
    expect(timers.mock.calls.filter(([, delay]) => delay === 2500)).toHaveLength(0);
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(expired).not.toHaveBeenCalled();
  });
});

describe("Composer steer", () => {
  it("sends the draft into the running turn and clears the composer", async () => {
    const { steer, textarea } = await setup();
    fireEvent.change(textarea, { target: { value: "use vitest" } });
    steerNow();
    await waitFor(() => expect(steer).toHaveBeenCalledWith(THREAD, { text: "use vitest" }));
    expect(textarea.value).toBe("");
    expect(screen.getByText("Steering…")).toBeTruthy();
  });

  it("gives the draft back when the steer is rejected", async () => {
    const { steer, textarea } = await setup();
    steer.mockRejectedValueOnce(new Error("nothing to steer"));
    fireEvent.change(textarea, { target: { value: "too late" } });
    steerNow();
    await waitFor(() => expect(textarea.value).toBe("too late"));
    expect(screen.getByText(/Couldn't steer/)).toBeTruthy();
  });

  it.each([
    ["queue", "it's queued for when the turn ends"],
    ["conversation", "it may still act on it"],
  ] as const)(
    "leaves the box empty when Gram kept the message (%s), saying so",
    async (kept, why) => {
      const { steer, textarea } = await setup();
      steer.mockRejectedValueOnce(new InvalidState({ message: why, kept }));
      fireEvent.change(textarea, { target: { value: "use vitest" } });
      steerNow();
      await waitFor(() => expect(screen.getByText(why)).toBeTruthy());
      expect(textarea.value).toBe("");
    },
  );

  it("waits for a dropped connection with the draft still in the box, saying so, then steers", async () => {
    const { api, steer, textarea } = await setup();
    // The mock's monitor is the full control the feeds report through.
    const connection = api.connection;
    const feed = Symbol("feed");
    connection.opened(feed);
    connection.failed(feed, 1, Date.now() + 60_000);
    fireEvent.change(textarea, { target: { value: "after the wake" } });
    steerNow();
    await waitFor(() => expect(screen.getByText(/Waiting for the connection/)).toBeTruthy());
    // A second press while it waits queues nothing, and the notice stays past a flash's 2.5 s.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    steerNow();
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    vi.useRealTimers();
    expect(screen.getByText(/Waiting for the connection/)).toBeTruthy();
    // Kept where a reload of the window keeps it.
    expect(textarea.value).toBe("after the wake");
    expect(useDraftStore.getState().text[THREAD]).toBe("after the wake");
    expect(steer).not.toHaveBeenCalled();
    connection.opened(feed);
    await waitFor(() => expect(steer).toHaveBeenCalledWith(THREAD, { text: "after the wake" }));
    expect(textarea.value).toBe("");
    expect(screen.queryByText(/Waiting for the connection/)).toBeNull();
  });

  it("sends nothing by itself once the draft changed while it waited, nor after the composer went", async () => {
    const { api, steer, textarea } = await setup();
    const connection = api.connection;
    const feed = Symbol("feed");
    connection.opened(feed);
    connection.failed(feed, 1, Date.now() + 60_000);
    fireEvent.change(textarea, { target: { value: "first thought" } });
    steerNow();
    await waitFor(() => expect(screen.getByText(/Waiting for the connection/)).toBeTruthy());
    fireEvent.change(textarea, { target: { value: "second thought" } });
    connection.opened(feed);
    await waitFor(() => expect(screen.getByText(/Connected again/)).toBeTruthy());
    expect(steer).not.toHaveBeenCalled();
    expect(textarea.value).toBe("second thought");

    // Pressed, then the thread left and opened again, pressed again: one steer, the new mount's.
    connection.failed(feed, 1, Date.now() + 60_000);
    steerNow();
    await waitFor(() => expect(screen.getByText(/Waiting for the connection/)).toBeTruthy());
    cleanup();
    await renderInRouter(<Composer threadId={THREAD} focused />, { api, path: `/t/${THREAD}` });
    // The ended wait lets go of the thread a tick later, long before a person presses again.
    await new Promise((resolve) => setTimeout(resolve, 0));
    steerNow();
    connection.opened(feed);
    await waitFor(() => expect(steer).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(steer).toHaveBeenCalledTimes(1);
    expect(steer).toHaveBeenCalledWith(THREAD, { text: "second thought" });
  });

  it("sends nothing by itself when a file pasted while it waited is still uploading", async () => {
    const { api, steer, textarea } = await setup();
    vi.spyOn(api, "uploadAttachment").mockReturnValue(new Promise(() => {}));
    const connection = api.connection;
    const feed = Symbol("feed");
    connection.opened(feed);
    connection.failed(feed, 1, Date.now() + 60_000);
    fireEvent.change(textarea, { target: { value: "with a screenshot" } });
    steerNow();
    await waitFor(() => expect(screen.getByText(/Waiting for the connection/)).toBeTruthy());
    const file = new File(["x"], "shot.txt", { type: "text/plain" });
    fireEvent.paste(textarea, { clipboardData: { files: [file], getData: () => "" } });
    await waitFor(() => expect(screen.getByText("shot.txt")).toBeTruthy());
    connection.opened(feed);
    await waitFor(() => expect(screen.getByText(/Connected again/)).toBeTruthy());
    expect(steer).not.toHaveBeenCalled();
    expect(textarea.value).toBe("with a screenshot");
    expect(screen.getByText("shot.txt")).toBeTruthy();
  });

  it("keeps Stop beside one delivery button, which sends once there is a draft", async () => {
    const { textarea } = await setup();
    fireEvent.change(textarea, { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    // Nothing typed: the face says the way in and puts the caret in the field, sending nothing.
    const empty = screen.getByRole("button", { name: "Steer" });
    expect(empty.hasAttribute("disabled")).toBe(false);
    expect(screen.getByTestId("delivery-button").hasAttribute("data-filled")).toBe(false);
    fireEvent.change(textarea, { target: { value: "use vitest" } });
    expect(screen.getByTestId("delivery-button").hasAttribute("data-filled")).toBe(true);
    // One send control: no second Steer or Queue button, and Stop stays.
    expect(screen.getAllByRole("button", { name: /^(Steer|Queue|Interrupt)$/ })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(screen.getByTestId("running-edge")).toBeTruthy();
  });

  it("stops the turn from the empty button, but not on a double click's second click", async () => {
    const { api, textarea } = await setup();
    const interrupt = vi.spyOn(api, "interrupt").mockResolvedValue(undefined);
    fireEvent.change(textarea, { target: { value: "" } });
    const stop = screen.getByRole("button", { name: "Stop" });
    fireEvent.click(stop, { detail: 2 });
    expect(interrupt).not.toHaveBeenCalled();
    fireEvent.click(stop, { detail: 1 });
    expect(interrupt).toHaveBeenCalledTimes(1);
  });

  it.each(["needsApproval", "needsInput"] as const)(
    "steps Stop back to an outline, with no turning ring, while the turn waits on you (%s)",
    async (status) => {
      const { api, textarea } = await setup({ status });
      const interrupt = vi.spyOn(api, "interrupt").mockResolvedValue(undefined);
      fireEvent.change(textarea, { target: { value: "" } });
      const stop = screen.getByRole("button", { name: "Stop" });
      expect(stop.hasAttribute("data-waiting")).toBe(true);
      expect(stop.className).not.toContain("bg-foreground");
      expect(screen.queryByTestId("stop-ring")).toBeNull();
      // It still stops the turn, as before.
      fireEvent.click(stop, { detail: 1 });
      expect(interrupt).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps Stop the solid pill, its ring turning, while the turn runs", async () => {
    const { textarea } = await setup();
    fireEvent.change(textarea, { target: { value: "" } });
    const stop = screen.getByRole("button", { name: "Stop" });
    expect(stop.hasAttribute("data-waiting")).toBe(false);
    expect(stop.className).toContain("bg-foreground");
    expect(screen.getByTestId("stop-ring")).toBeTruthy();
  });

  it("turns to Queue while ⌥ is down and to Interrupt while ⌘ is, and back to Steer", async () => {
    const { textarea } = await setup();
    fireEvent.change(textarea, { target: { value: "use vitest" } });
    fireEvent.keyDown(window, { key: "Alt", altKey: true });
    expect(screen.getByRole("button", { name: "Queue" })).toBeTruthy();
    fireEvent.keyUp(window, { key: "Alt" });
    fireEvent.keyDown(window, { key: "Meta", metaKey: true });
    expect(screen.getByRole("button", { name: "Interrupt" })).toBeTruthy();
    fireEvent.keyUp(window, { key: "Meta" });
    expect(screen.getByRole("button", { name: "Steer" })).toBeTruthy();
  });

  it("steers on Enter, queues on ⌥Enter and interrupts on ⌘. with a draft", async () => {
    useServerSettings.setState({ settings: DEFAULT_SETTINGS });
    const { api, steer, textarea } = await setup();
    const send = vi.spyOn(api, "send").mockResolvedValue({ queued: true });
    const interrupt = vi.spyOn(api, "interrupt").mockResolvedValue(undefined);
    fireEvent.change(textarea, { target: { value: "skip e2e" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(steer).toHaveBeenCalledWith(THREAD, { text: "skip e2e" }));
    fireEvent.change(textarea, { target: { value: "then the changelog" } });
    fireEvent.keyDown(textarea, { key: "Enter", altKey: true });
    await waitFor(() => expect(send).toHaveBeenCalledWith(THREAD, { text: "then the changelog" }));
    fireEvent.change(textarea, { target: { value: "wrong branch" } });
    fireEvent.keyDown(textarea, { key: ".", code: "Period", ctrlKey: true });
    await waitFor(() =>
      expect(steer).toHaveBeenLastCalledWith(THREAD, { text: "wrong branch" }, { interrupt: true }),
    );
    // With a draft, ⌘. stops the turn for it in one step; it never stops it bare.
    expect(interrupt).not.toHaveBeenCalled();
  });

  it("shows the way in before anything is typed, and says it in the empty field", async () => {
    const { textarea } = await setup();
    fireEvent.change(textarea, { target: { value: "" } });
    expect(screen.getByTestId("delivery-button").textContent).toContain("Steer");
    expect(textarea.placeholder).toMatch(/^Steer the agent…/);
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  });

  it("sends the way picked on the chip, for that message only", async () => {
    const { api, steer, textarea } = await setup();
    const send = vi.spyOn(api, "send").mockResolvedValue({ queued: true });
    fireEvent.click(screen.getByTestId("delivery-menu"));
    const items = await screen.findAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^SteerAfter the current tool call, cancelling nothing/),
      expect.stringMatching(/^QueueAfter the turn ends/),
      expect.stringMatching(/^InterruptStops the turn now, cutting off tool calls/),
    ]);
    fireEvent.click(screen.getByTestId("delivery-queue"));
    await waitFor(() =>
      expect(textarea.placeholder).toMatch(/^Queue a message for after this turn…/),
    );
    expect(screen.getByTestId("delivery-button").textContent).toContain("Queue");
    fireEvent.change(textarea, { target: { value: "then the changelog" } });
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(steer).not.toHaveBeenCalled();
    // The next message is a steer again.
    await waitFor(() =>
      expect(screen.getByTestId("delivery-button").textContent).toContain("Steer"),
    );
    fireEvent.click(screen.getByTestId("delivery-menu"));
    fireEvent.click(await screen.findByTestId("delivery-interrupt"));
    fireEvent.change(textarea, { target: { value: "stop" } });
    fireEvent.click(screen.getByRole("button", { name: "Interrupt" }));
    await waitFor(() =>
      expect(steer).toHaveBeenCalledWith(THREAD, { text: "stop" }, { interrupt: true }),
    );
  });

  it.each(["needsApproval", "needsInput"] as const)(
    "steers into a turn waiting on a card, saying when the agent reads it (%s)",
    async (status) => {
      useServerSettings.setState({ settings: DEFAULT_SETTINGS });
      const { steer, textarea } = await setup({ status });
      expect(screen.getByTestId("delivery-button").textContent).toContain("Steer");
      fireEvent.click(screen.getByTestId("delivery-menu"));
      const items = await screen.findAllByRole("menuitemradio");
      expect(items.map((item) => item.textContent)).toEqual([
        expect.stringMatching(/^SteerAfter you answer the card, cancelling nothing/),
        expect.stringMatching(/^QueueAfter the turn ends/),
        expect.stringMatching(/^InterruptStops the turn, withdrawing the card, then sends/),
      ]);
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      fireEvent.change(textarea, { target: { value: "and the docs" } });
      fireEvent.keyDown(textarea, { key: "Enter" });
      await waitFor(() => expect(steer).toHaveBeenCalledWith(THREAD, { text: "and the docs" }));
      expect(await screen.findByText(/reads it once the card is answered/)).toBeTruthy();
      fireEvent.change(textarea, { target: { value: "stop, do this" } });
      fireEvent.keyDown(textarea, { key: ".", code: "Period", ctrlKey: true });
      await waitFor(() =>
        expect(steer).toHaveBeenLastCalledWith(
          THREAD,
          { text: "stop, do this" },
          { interrupt: true },
        ),
      );
      expect(await screen.findByText("Stopping the turn, then sending…")).toBeTruthy();
    },
  );

  it("interrupts at a card on an agent with no interrupting steer, as a stop then the message", async () => {
    const { steer, textarea } = await setup({ status: "needsApproval", interrupts: false });
    fireEvent.click(screen.getByTestId("delivery-menu"));
    const interrupt = await screen.findByTestId("delivery-interrupt");
    expect(interrupt.hasAttribute("data-disabled")).toBe(false);
    expect(interrupt.textContent).toContain("Stops the turn, withdrawing the card, then sends");
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.change(textarea, { target: { value: "wrong branch" } });
    fireEvent.keyDown(textarea, { key: ".", code: "Period", ctrlKey: true });
    await waitFor(() =>
      expect(steer).toHaveBeenCalledWith(THREAD, { text: "wrong branch" }, { interrupt: true }),
    );
    expect(await screen.findByText("Stopping the turn, then sending…")).toBeTruthy();
  });

  it("steers an interrupt into an agent that can't stop for a message, and says so", async () => {
    const { steer, textarea } = await setup({ interrupts: false });
    fireEvent.change(textarea, { target: { value: "wrong branch" } });
    fireEvent.keyDown(textarea, { key: ".", code: "Period", ctrlKey: true });
    await waitFor(() => expect(steer).toHaveBeenCalledWith(THREAD, { text: "wrong branch" }));
    expect(await screen.findByText(/can't be interrupted for a message/)).toBeTruthy();
  });

  it("queues rather than steers for an agent that takes no input mid-turn", async () => {
    const { textarea, steer, api } = await setup({ steers: false });
    const send = vi.spyOn(api, "send").mockResolvedValue({ queued: true });
    fireEvent.change(textarea, { target: { value: "use vitest" } });
    fireEvent.keyDown(window, { key: "Meta", metaKey: true });
    expect(screen.queryByRole("button", { name: "Interrupt" })).toBeNull();
    // Steer and Interrupt stay listed, greyed, saying why, rather than dropping out.
    fireEvent.click(screen.getByTestId("delivery-menu"));
    for (const way of ["steer", "interrupt"]) {
      const item = await screen.findByTestId(`delivery-${way}`);
      expect(item.hasAttribute("data-disabled")).toBe(true);
      expect(item.textContent).toContain("can't take a message mid-turn");
    }
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Queue" }), { metaKey: true });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(steer).not.toHaveBeenCalled();
  });

  it("sends rather than steers into a turn whose folder is gone, keeping the draft with why", async () => {
    useServerSettings.setState({ settings: DEFAULT_SETTINGS });
    const { api, steer, textarea } = await setup({ missing: true });
    // As the server refuses any send to a thread whose folder is gone, mid-turn too.
    const send = vi
      .spyOn(api, "send")
      .mockRejectedValue(new Error("This thread's folder no longer exists: /work/repo"));
    expect(screen.queryByRole("button", { name: "Steer" })).toBeNull();
    fireEvent.change(textarea, { target: { value: "carry on" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledWith(THREAD, { text: "carry on" }));
    expect(steer).not.toHaveBeenCalled();
    await waitFor(() => expect(textarea.value).toBe("carry on"));
    expect(screen.getByText(/Couldn't send: This thread's folder no longer exists/)).toBeTruthy();
    expect(screen.queryByText("Steering…")).toBeNull();
  });

  it("keeps Stop in the right-click menu while a draft has the button", async () => {
    const { api, textarea } = await setup();
    const interrupt = vi.spyOn(api, "interrupt").mockResolvedValue(undefined);
    fireEvent.change(textarea, { target: { value: "use vitest" } });
    fireEvent.contextMenu(screen.getByTestId("send-menu-trigger"));
    const steer = await screen.findByRole("menuitem", { name: /^Steer/ });
    expect(steer.textContent).toMatch(/(↵|Enter)$/);
    expect(await screen.findByRole("menuitem", { name: /^Interrupt/ })).toBeTruthy();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Stop" }));
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe("use vitest");
  });
});

describe("Composer diff comments", () => {
  const comment: DiffComment = {
    id: "c1",
    path: "src/retry.ts",
    side: "new",
    start: 13,
    end: 14,
    snippet: "+  const clock = useFakeTimers();\n   const op = flaky(2);",
    note: "Use the shared fake clock.",
  };

  it("shows a chip per comment and sends them ahead of the text", async () => {
    useDiffCommentsStore.getState().add(THREAD, comment);
    const { steer, textarea } = await setup();
    expect(screen.getByTestId("diff-comment-chip").textContent).toContain("src/retry.ts:13-14");
    fireEvent.change(textarea, { target: { value: "then rerun" } });
    steerNow();
    await waitFor(() => expect(steer).toHaveBeenCalled());
    expect(steer.mock.calls[0]![1].text).toBe(
      [
        "A review comment on the diff:",
        "src/retry.ts:13-14\n```diff\n+  const clock = useFakeTimers();\n   const op = flaky(2);\n```\nUse the shared fake clock.",
        "then rerun",
      ].join("\n\n"),
    );
    expect(screen.queryByTestId("diff-comment-chip")).toBeNull();
    expect(useDiffCommentsStore.getState().byThread[THREAD]).toEqual([]);
  });

  it("sends comments alone, and gives them back apart from the text when rejected", async () => {
    useDiffCommentsStore.getState().add(THREAD, comment);
    const { steer, textarea } = await setup();
    steer.mockRejectedValueOnce(new Error("nothing to steer"));
    // Comments alone are enough to send.
    steerNow();
    await waitFor(() => expect(screen.getByText(/Couldn't steer/)).toBeTruthy());
    expect(textarea.value).toBe("");
    expect(useDiffCommentsStore.getState().byThread[THREAD]).toEqual([comment]);
  });

  it("gives the text and comments back when a send is rejected", async () => {
    useDiffCommentsStore.getState().add(THREAD, comment);
    const { api, textarea } = await setup();
    const send = vi.spyOn(api, "send").mockRejectedValueOnce(new Error("offline"));
    fireEvent.change(textarea, { target: { value: "then rerun" } });
    fireEvent.click(screen.getByRole("button", { name: /^(Send|Queue|Steer)$/ }), { altKey: true });
    await waitFor(() => expect(send).toHaveBeenCalled());
    await waitFor(() => expect(textarea.value).toBe("then rerun"));
    expect(useDiffCommentsStore.getState().byThread[THREAD]).toEqual([comment]);
  });

  it("keeps what was typed while a rejected send was in flight", async () => {
    const { api, textarea } = await setup();
    const inFlight = Promise.withResolvers<never>();
    vi.spyOn(api, "send").mockReturnValueOnce(inFlight.promise);
    fireEvent.change(textarea, { target: { value: "first" } });
    fireEvent.click(screen.getByRole("button", { name: /^(Send|Queue|Steer)$/ }), { altKey: true });
    await waitFor(() => expect(textarea.value).toBe(""));
    fireEvent.change(textarea, { target: { value: "second" } });
    inFlight.reject(new Error("offline"));
    await waitFor(() => expect(textarea.value).toBe("first\n\nsecond"));
  });

  it("gives a slash command Gram failed at back the same way", async () => {
    const { api, textarea } = await setup();
    const inFlight = Promise.withResolvers<never>();
    const rename = vi.spyOn(api, "rename").mockReturnValueOnce(inFlight.promise);
    fireEvent.change(textarea, { target: { value: "/rename Retry without sleeps" } });
    fireEvent.click(screen.getByRole("button", { name: /^(Send|Queue|Steer)$/ }), { altKey: true });
    await waitFor(() => expect(textarea.value).toBe(""));
    expect(rename).toHaveBeenCalledWith(THREAD, "Retry without sleeps");
    fireEvent.change(textarea, { target: { value: "second" } });
    inFlight.reject(new Error("offline"));
    await waitFor(() => expect(textarea.value).toBe("/rename Retry without sleeps\n\nsecond"));
  });

  it("drops a comment from its chip", async () => {
    useDiffCommentsStore.getState().add(THREAD, comment);
    await setup();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove the comment on src/retry.ts:13-14" }),
    );
    expect(screen.queryByTestId("diff-comment-chip")).toBeNull();
  });
});

describe("Composer suggestions on open", () => {
  it("asks once for an idle thread's suggestions, and again after a resync or a plan edit drops them", async () => {
    useServerSettings.setState({ settings: DEFAULT_SETTINGS });
    useThreadsStore.setState({
      byId: {
        [THREAD]: {
          status: "idle",
          thread: { id: THREAD, checkout: { path: "/work/repo" }, lastActivityAt: 1 },
        },
      } as never,
    });
    const api = createMockApi({ speed: 0, autoplay: false });
    const ask = vi.spyOn(api, "threadSuggestions").mockResolvedValue({
      threadId: THREAD,
      turnId: "turn-1" as never,
      replies: ["Push it"],
    });
    await renderInRouter(<Composer threadId={THREAD} focused />, { api, path: `/t/${THREAD}` });
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(useSuggestionsStore.getState().byThread[THREAD]).toBeDefined());
    useSuggestionsStore.getState().reset();
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(useSuggestionsStore.getState().byThread[THREAD]).toBeDefined());
    // Taken back for an edited plan: asked for again, once each time.
    const takeBack = () =>
      useSuggestionsStore
        .getState()
        .offer({ threadId: THREAD, turnId: "turn-1" as never, replies: [], stale: true });
    takeBack();
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(useSuggestionsStore.getState().byThread[THREAD]?.stale).toBe(false));
    takeBack();
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(4));
    useSuggestionsStore.setState({ byThread: {}, generation: 0 });
  });
});

describe("Composer suggestion ghost", () => {
  const GHOSTED = "t-ghost" as ThreadId;
  const REPLY = "Check whether CI is passing.";
  const setupGhost = async () => {
    useServerSettings.setState({ settings: DEFAULT_SETTINGS });
    useThreadsStore.setState({
      byId: {
        [GHOSTED]: {
          status: "idle",
          thread: { id: GHOSTED, checkout: { path: "/work/repo" }, lastActivityAt: 1 },
        },
      } as never,
    });
    const api = createMockApi({ speed: 0, autoplay: false });
    vi.spyOn(api, "threadSuggestions").mockResolvedValue({
      threadId: GHOSTED,
      turnId: "turn-1" as never,
      replies: [REPLY],
    });
    // A turn still open on the server: the message waits in its queue and no new turn starts.
    const send = vi.spyOn(api, "send").mockResolvedValue({ queued: true });
    await renderInRouter(<Composer threadId={GHOSTED} focused />, { api, path: `/t/${GHOSTED}` });
    const textarea = screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" });
    fireEvent.focus(textarea);
    return { send, textarea };
  };

  afterEach(() => {
    useSuggestionsStore.setState({ byThread: {}, generation: 0 });
  });

  it("is replaced by typing, and Enter sends only what was typed", async () => {
    const { send, textarea } = await setupGhost();
    await waitFor(() => expect(screen.getByTestId("composer-ghost").textContent).toContain(REPLY));
    fireEvent.change(textarea, { target: { value: "merge it" } });
    expect(screen.queryByTestId("composer-ghost")).toBeNull();
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledWith(GHOSTED, { text: "merge it" }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("is sent once: what was sent doesn't come back into the box while the message waits", async () => {
    const { send, textarea } = await setupGhost();
    await waitFor(() => expect(screen.getByTestId("composer-ghost")).toBeTruthy());
    fireEvent.keyDown(textarea, { key: "ArrowRight" });
    expect(textarea.value).toBe(REPLY);
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledWith(GHOSTED, { text: REPLY }));
    expect(textarea.value).toBe("");
    expect(screen.queryByTestId("composer-ghost")).toBeNull();
    // → and Enter again, as on a box that looks as it did before the send: nothing goes.
    fireEvent.keyDown(textarea, { key: "ArrowRight" });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(textarea.value).toBe("");
    expect(send).toHaveBeenCalledTimes(1);
  });
});
