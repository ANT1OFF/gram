import { describe, expect, it } from "vitest";
import { ASK_CARD_LEAST, askCardBounds, fitsAbove } from "./ask-card-bounds.ts";
import { paneBoundsOf } from "./site-pane-bounds.ts";

const content = { width: 1200, height: 800 };
const prompt = { x: 200, y: 640, width: 800, height: 120 };

describe("where the ask's card goes", () => {
  it("docks above the prompt box, as wide as it", () => {
    expect(askCardBounds(content, prompt, 264)).toEqual({
      x: 200,
      y: 368,
      width: 800,
      height: 264,
    });
  });

  it("goes to the bottom of a page with no prompt box", () => {
    const { x, y, width, height } = askCardBounds(content, undefined, 264)!;
    expect(y + height).toBe(content.height - 12);
    expect(x + width / 2).toBe(content.width / 2);
  });

  it("stays whole and readable wherever a page says its prompt box is", () => {
    const boxes = [
      { x: 0, y: 0, width: 1, height: 1 },
      { x: 1199, y: 799, width: 1, height: 1 },
      { x: -1e9, y: -1e9, width: 2e9, height: 2e9 },
      { x: 0, y: 100, width: 1200, height: 700 },
      { x: 0, y: 799, width: 1e9, height: 5 },
      { x: Number.NaN, y: 0, width: 10, height: 10 },
      { x: "1", y: {}, width: null, height: [] },
      null,
      "box",
    ];
    for (const box of boxes)
      for (const wanted of [0, 264, 1e9]) {
        const at = askCardBounds(content, paneBoundsOf(box, 1, content), wanted)!;
        const told = JSON.stringify([box, wanted, at]);
        expect(at.x, told).toBeGreaterThanOrEqual(0);
        expect(at.y, told).toBeGreaterThanOrEqual(44);
        expect(at.x + at.width, told).toBeLessThanOrEqual(content.width);
        expect(at.y + at.height, told).toBeLessThanOrEqual(content.height);
        expect(at.width, told).toBeGreaterThanOrEqual(ASK_CARD_LEAST.width);
        if (wanted > 0) expect(at.height, told).toBeGreaterThanOrEqual(ASK_CARD_LEAST.height);
      }
  });

  it("fits above a prompt box only whole", () => {
    expect(fitsAbove(prompt, 588)).toBe(true);
    expect(fitsAbove(prompt, 589)).toBe(false);
    expect(fitsAbove({ ...prompt, y: 271 }, 0)).toBe(false);
  });

  it("gives no bounds in a window too small to read an ask in", () => {
    expect(askCardBounds({ width: 380, height: 800 }, undefined, 264)).toBeUndefined();
    expect(askCardBounds({ width: 1200, height: 250 }, prompt, 264)).toBeUndefined();
    expect(askCardBounds({ width: 480, height: 400 }, prompt, 264)).toBeDefined();
  });
});
