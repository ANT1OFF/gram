// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Textarea } from "./input";

afterEach(cleanup);

describe("Textarea", () => {
  it("marks itself invalid only when asked", () => {
    render(<Textarea aria-label="Bad" invalid />);
    render(<Textarea aria-label="Good" invalid={false} />);
    expect(screen.getByRole("textbox", { name: "Bad" }).getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("textbox", { name: "Good" }).hasAttribute("aria-invalid")).toBe(false);
  });
});
