// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ReasoningBlock } from "./reasoning-block";

afterEach(cleanup);

describe("ReasoningBlock", () => {
  it("leaves nothing behind once the thinking is done", () => {
    const { container } = render(<ReasoningBlock isStreaming={false} />);
    expect(container.innerHTML).toBe("");
  });
});
