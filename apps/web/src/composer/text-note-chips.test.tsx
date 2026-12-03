// @vitest-environment happy-dom
import type { ThreadId } from "@gram/contracts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { useTextNotesStore, type TextNote } from "@/stores/text-notes";

import { TextNoteChips } from "./text-note-chips";

const T = "t-1" as ThreadId;
const NOTE: TextNote = {
  id: "n1",
  source: { kind: "file", label: "src/retry.ts" },
  quote: "export async function retry",
  note: "",
};

afterEach(() => {
  cleanup();
  useTextNotesStore.setState({ byThread: {}, editing: {} });
});

const field = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note for the agent" });

describe("TextNoteChips", () => {
  it("keeps a note on Enter, and Esc on a reopened note puts back what it said", () => {
    useTextNotesStore.getState().add(T, NOTE);
    render(<TextNoteChips threadId={T} />);
    fireEvent.change(field(), { target: { value: "Why async?" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(screen.queryByTestId("text-note-editor")).toBeNull();

    fireEvent.click(screen.getByTestId("text-note-chip").querySelector("button")!);
    fireEvent.change(field(), { target: { value: "Something else" } });
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(useTextNotesStore.getState().byThread[T]).toEqual([{ ...NOTE, note: "Why async?" }]);
  });

  it("drops a new note on Esc, and a kept one from its ×", () => {
    useTextNotesStore.getState().add(T, NOTE);
    render(<TextNoteChips threadId={T} />);
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(useTextNotesStore.getState().byThread[T]).toEqual([]);

    act(() => useTextNotesStore.getState().add(T, NOTE));
    fireEvent.keyDown(field(), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: /Remove the note/ }));
    expect(useTextNotesStore.getState().byThread[T]).toEqual([]);
  });
});
