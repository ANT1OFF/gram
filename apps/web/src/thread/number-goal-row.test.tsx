// @vitest-environment happy-dom
import type { NumberGoal } from "@gram/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { NumberGoalRow } from "./number-goal-row";

const goal = (...values: readonly (number | undefined)[]): NumberGoal => ({
  id: "g1",
  title: "Test time",
  command: "npm test",
  reads: "seconds",
  direction: "atMost",
  target: 50,
  tries: 2,
  startedAt: 1,
  readings: values.map((value, index) => ({
    at: index,
    ...(value === undefined ? {} : { value }),
    ...(index === 0 ? {} : { change: "Shared setup" }),
  })),
});
const said = (shown: NumberGoal) => {
  render(<NumberGoalRow goal={shown} />);
  const text = screen.getByTestId("number-goal").textContent;
  cleanup();
  return text;
};

afterEach(cleanup);

describe("NumberGoalRow", () => {
  it("says the number, its target and the tries used", () => {
    expect(said(goal(59.5))).toBe("Test time: 59.5 sTarget at most 50 sAt the start");
    expect(said(goal(59.5, 55))).toBe("Test time: 55 sTarget at most 50 sTry 1 of 2: Shared setup");
  });

  it("says how it ended", () => {
    expect(said(goal(59, 50))).toContain("at most 50 s, reached");
    expect(said(goal(59, 55, undefined))).toContain("no number");
    expect(said(goal(59, 55, 52))).toContain("at most 50 s, not reached");
  });
});
