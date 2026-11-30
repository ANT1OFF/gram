// The app's page says where its pane is; main lays the hosted view only inside the window's own
// content, at the window's points, and nowhere for a box it can't read.

import { describe, expect, it } from "vitest";

import { paneBoundsOf } from "./site-pane-bounds.ts";

const content = { width: 1200, height: 800 };

describe("paneBoundsOf", () => {
  it("scales the page's box by its zoom into the window's points", () => {
    expect(paneBoundsOf({ x: 260, y: 40, width: 700, height: 600 }, 1, content)).toEqual({
      x: 260,
      y: 40,
      width: 700,
      height: 600,
    });
    expect(paneBoundsOf({ x: 100, y: 20, width: 400, height: 300 }, 1.25, content)).toEqual({
      x: 125,
      y: 25,
      width: 500,
      height: 375,
    });
  });

  it("holds the view inside the window's content", () => {
    expect(paneBoundsOf({ x: -50, y: -10, width: 5000, height: 5000 }, 1, content)).toEqual({
      x: 0,
      y: 0,
      width: 1200,
      height: 800,
    });
  });

  it("refuses a box it can't read, or one with no room", () => {
    for (const box of [
      undefined,
      null,
      "0,0,10,10",
      { x: 0, y: 0, width: 10 },
      { x: Number.NaN, y: 0, width: 10, height: 10 },
      { x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 10 },
      { x: "0", y: 0, width: 10, height: 10 },
      { x: 0, y: 0, width: 0, height: 100 },
      { x: 1300, y: 0, width: 100, height: 100 },
    ])
      expect(paneBoundsOf(box, 1, content), JSON.stringify(box)).toBeUndefined();
  });
});
