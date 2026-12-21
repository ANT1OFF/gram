import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { COMPANION_FIGURES, CompanionFigure } from "./companion-figure";

const draw = (props: Parameters<typeof CompanionFigure>[0]) =>
  renderToStaticMarkup(<CompanionFigure {...props} />);

describe("the kit's companion figure", () => {
  it("offers every companion Gram ships, Mote first", () => {
    expect(COMPANION_FIGURES[0]).toEqual({ id: "mote", name: "Mote" });
    expect(new Set(COMPANION_FIGURES.map(({ id }) => id)).size).toBe(COMPANION_FIGURES.length);
    for (const { id } of COMPANION_FIGURES)
      expect(draw({ figure: id })).toContain(`data-skin="${id}"`);
  });

  it("draws the state it is given", () => {
    for (const pose of ["idle", "working", "needs", "reply", "error"] as const)
      expect(draw({ pose })).toContain(`data-state="${pose}"`);
    expect(draw({ pose: "listening" })).toContain('data-pose="listening"');
  });

  it("falls back to Mote for an id it does not know", () => {
    expect(draw({ figure: "somebody" })).toContain('data-skin="mote"');
  });

  it("is decoration unless it is named", () => {
    expect(draw({})).toMatch(/^<span[^>]*aria-hidden="true"/u);
    expect(draw({ label: "Saga, working" })).toContain('role="img" aria-label="Saga, working"');
  });
});
