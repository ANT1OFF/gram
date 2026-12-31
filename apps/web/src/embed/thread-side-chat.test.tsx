// @vitest-environment happy-dom
/* oxlint-disable anti-slop/no-module-mocking -- happy-dom has no socket */
import type { ThreadId } from "@gram/contracts";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { createMockApi } from "@/api/mock";
import { useSideChatStore } from "@/side-chat/side-chat-store";
import { useTextNotesStore } from "@/stores/text-notes";

import type { ThreadSideDraft, ThreadSideQuestion } from "./contract";
import { ThreadSideChat } from "./thread-side-chat";

const THREAD = "t-flaky" as ThreadId;
const rpc = vi.hoisted(() => ({ createRpcApi: vi.fn() }));
vi.mock("@/api/rpc", () => rpc);

const DONE = /The thread is still working on the timer/;

const server = () => {
  const api = Object.assign(createMockApi({ speed: 0, autoplay: false }), { close: vi.fn() });
  rpc.createRpcApi.mockResolvedValue(api);
  return { api, asked: vi.spyOn(api, "askSideChat") };
};

const answered = () =>
  waitFor(() =>
    expect(screen.getAllByTestId("side-chat-answer").at(-1)?.textContent).toMatch(DONE),
  );

let nth = 0;
const question = (text: string, about?: string): ThreadSideQuestion => ({
  id: `question-${(nth += 1)}`,
  text,
  about,
});

const onAdd = vi.fn();
function Page({ first = [], about }: { first?: readonly ThreadSideQuestion[]; about?: string }) {
  const [held, setHeld] = useState(first);
  const [draft, setDraft] = useState<ThreadSideDraft>({ text: "", about });
  return (
    <>
      <button type="button" onClick={() => setHeld((was) => [...was, question("Second")])}>
        Hold another
      </button>
      <ThreadSideChat
        threadId={THREAD}
        server={{ base: "/cells/acme/" }}
        waiting={held}
        onAsked={(id) => setHeld((was) => was.filter((one) => one.id !== id))}
        onTakeBack={({ id, text }) => {
          setHeld((was) => was.filter((one) => one.id !== id));
          setDraft({ text });
        }}
        draft={draft}
        onDraft={setDraft}
        onAdd={onAdd}
        meanwhile={<p>Write it now</p>}
      />
    </>
  );
}

const field = () =>
  screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Ask the side chat" });
const questions = () => screen.queryAllByTestId("side-chat-question").map((one) => one.textContent);

const says = () =>
  within(screen.getByTestId("side-chat"))
    .getAllByRole("status")
    .map((one) => one.textContent)
    .join(" ");

afterEach(() => {
  cleanup();
  rpc.createRpcApi.mockReset();
  onAdd.mockReset();
  useSideChatStore.setState({ views: {}, drafts: {} });
});

it("shows the page's own box until it is open, then asks what the page holds, once", async () => {
  const { asked } = server();
  const held = question("Why is it flaky?", "It is fixed now.");
  const { unmount } = render(<Page first={[held]} />);
  expect(screen.getByText("Write it now")).toBeTruthy();
  await answered();
  expect(screen.queryByText("Write it now")).toBeNull();
  expect(questions()).toEqual(["It is fixed now.Why is it flaky?"]);
  expect(asked).toHaveBeenCalledExactlyOnceWith(THREAD, {
    text: "Why is it flaky?",
    about: "It is fixed now.",
  });
  unmount();
  render(<Page first={[held]} />);
  await field();
  expect(asked).toHaveBeenCalledOnce();
});

it("asks a question that comes during an answer once that answer is done", async () => {
  const { api, asked } = server();
  render(<Page first={[question("First /wait")]} />);
  expect(await screen.findByRole("button", { name: "Stop" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Hold another" }));
  expect(await screen.findByText("Asked when this answer is done")).toBeTruthy();
  expect(questions()).toEqual(["First /wait", "Second"]);
  expect(asked).toHaveBeenCalledOnce();
  await act(() => api.stopSideChat(THREAD));
  await answered();
  expect(asked).toHaveBeenCalledTimes(2);
  expect(questions()).toEqual(["First /wait", "Second"]);
  expect(screen.queryByText("Asked when this answer is done")).toBeNull();
});

it("gives a question that did not arrive back to the page's draft, and says why", async () => {
  const { asked } = server();
  asked.mockRejectedValueOnce(new Error("The connection was lost."));
  render(<Page first={[question("Why?")]} />);
  expect((await screen.findByTestId("side-chat-error")).textContent).toContain(
    "The connection was lost.",
  );
  const box = await field();
  expect(box.value).toBe("Why?");
  fireEvent.keyDown(box, { key: "Enter" });
  await answered();
  expect(asked).toHaveBeenCalledTimes(2);
  expect(box.value).toBe("");
});

it("gives the page an answer quoted under its question, and leaves the app's notes alone", async () => {
  server();
  render(<Page first={[question("How does the retry back off?")]} />);
  fireEvent.click(await screen.findByTestId("side-chat-add"));
  const [text] = onAdd.mock.calls[0] as [string];
  expect(text).toMatch(/^From a side question “How does the retry back off\?”:\n\n> You asked/);
  expect(text).toContain("\n>\n> - `retry` doubles the wait each time\n");
  expect(text).toMatch(/the test uses\.\n\n$/);
  expect(useTextNotesStore.getState().byThread[THREAD]).toBeUndefined();
});

it("tells a screen reader that it answers and what came of it, not each word", async () => {
  server();
  render(<Page />);
  const box = await field();
  expect(says()).not.toContain("Answered");
  fireEvent.change(box, { target: { value: "Why? /wait" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(says()).toContain("Answering…"));
  expect(screen.getByRole("log", { name: "Side chat" }).getAttribute("aria-live")).toBe("off");
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  await waitFor(() => expect(says()).toContain("Stopped"));
  fireEvent.change(box, { target: { value: "And now?" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(says()).toContain("Answered: You asked: “And now?”."));
});

it("takes the cursor only when the box it replaces had it", async () => {
  server();
  render(
    <>
      <input aria-label="Elsewhere" />
      <Page />
    </>,
  );
  screen.getByLabelText("Elsewhere").focus();
  await field();
  expect(document.activeElement).toBe(screen.getByLabelText("Elsewhere"));
  cleanup();
  render(<Page />);
  const box = await field();
  expect(document.activeElement).toBe(box);
});

it("says why the thread can't be read, and tries again", async () => {
  const { api } = server();
  vi.spyOn(api, "sideChatFeed").mockImplementationOnce(() => {
    throw new Error("That thread isn't there.");
  });
  render(<Page />);
  expect(await screen.findByText("That thread isn't there.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await field()).toBeTruthy();
});

it("shows every question that waits, and gives any of them back", async () => {
  const { api, asked } = server();
  render(<Page first={[question("First /wait"), question("Second"), question("Third")]} />);
  expect(await screen.findByText("Asked when this answer is done")).toBeTruthy();
  expect(screen.getByText("Asked after the one above")).toBeTruthy();
  expect(questions()).toEqual(["First /wait", "Second", "Third"]);
  const [second] = screen.getAllByRole("button", { name: "Take back" });
  fireEvent.click(second!);
  const box = await field();
  expect(document.activeElement).toBe(box);
  expect(box.value).toBe("Second");
  expect(questions()).toEqual(["First /wait", "Third"]);
  await act(() => api.stopSideChat(THREAD));
  await waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
  expect(asked).toHaveBeenLastCalledWith(THREAD, { text: "Third", about: undefined });
});

it("keeps what is typed while a question is on its way", async () => {
  const { asked } = server();
  const arrives = Promise.withResolvers<void>();
  asked.mockReturnValueOnce(arrives.promise);
  render(<Page />);
  const box = await field();
  fireEvent.change(box, { target: { value: "How?" } });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(box.value).toBe("");
  await waitFor(() => expect(questions()).toEqual(["How?"]));
  fireEvent.change(box, { target: { value: "And who" } });
  await act(async () => arrives.resolve());
  expect(box.value).toBe("And who");
});

it("puts a question that did not arrive back ahead of what was typed since", async () => {
  const { asked } = server();
  const arrives = Promise.withResolvers<void>();
  asked.mockReturnValueOnce(arrives.promise);
  render(<Page />);
  const box = await field();
  fireEvent.change(box, { target: { value: "How?" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(asked).toHaveBeenCalled());
  fireEvent.change(box, { target: { value: "And who" } });
  await act(async () => arrives.reject(new Error("The connection was lost.")));
  expect((await screen.findByTestId("side-chat-error")).textContent).toContain("was lost");
  expect(box.value).toBe("How?\n\nAnd who");
});

it("puts the cursor in the question after Clear and after the passage is removed", async () => {
  server();
  render(<Page first={[question("Why?")]} about="It is fixed now." />);
  await answered();
  const box = await field();
  for (const name of ["Remove the passage", "Clear"]) {
    const button = screen.getByRole("button", { name });
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(box);
  }
  await waitFor(() => expect(questions()).toEqual([]));
});
