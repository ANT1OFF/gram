import { InvalidState, NotFound } from "@gram/contracts/core";
import { describe, expect, it } from "vitest";

import { errorMessage, folderProblem, isNotImplemented } from "./errors";

describe("folderProblem", () => {
  it("names a missing, non-folder or unreadable thread folder", () => {
    expect(folderProblem(new NotFound({ entity: "project", id: "/x" }))).toBe(
      "This thread's folder doesn't exist.",
    );
    expect(folderProblem(new InvalidState({ message: "Not a folder: /x" }))).toBe(
      "This thread's folder isn't a folder.",
    );
    expect(folderProblem(new InvalidState({ message: "Permission denied: /x" }))).toBe(
      "Permission denied: /x",
    );
    expect(folderProblem(new Error("NotFound: FileSystem.access (/Users/j/repo.)"))).toBe(
      "This thread's folder doesn't exist.",
    );
    expect(
      folderProblem(new InvalidState({ message: "This thread's folder no longer exists: /x" })),
    ).toBe("This thread's folder doesn't exist.");
  });

  it("leaves other errors alone", () => {
    expect(folderProblem(new NotFound({ entity: "queueItem", id: "q1" }))).toBeUndefined();
    expect(folderProblem(new InvalidState({ message: "Busy" }))).toBeUndefined();
    expect(folderProblem(new Error("boom"))).toBeUndefined();
  });
});

describe("errorMessage", () => {
  it("uses plain error messages", () => {
    expect(isNotImplemented(new Error("boom"))).toBe(false);
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("text")).toBe("text");
  });
});
