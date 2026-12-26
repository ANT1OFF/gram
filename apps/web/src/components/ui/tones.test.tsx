// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Badge } from "./badge";

afterEach(cleanup);

describe("Badge tones", () => {
  it("draws as a link with `render`", () => {
    render(
      <Badge variant="success" render={<a href="/checks" />}>
        Checks
      </Badge>,
    );
    const link = screen.getByRole("link", { name: "Checks" });
    expect(link.className).toContain("text-success");
  });
});
