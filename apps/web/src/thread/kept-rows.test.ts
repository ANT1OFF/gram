import { describe, expect, it } from "vitest";

import { keepRows, NOTHING_KEPT } from "./kept-rows";

const ids = (...each: string[]): ReadonlySet<string> => new Set(each);

describe("keepRows", () => {
  const live = ids("r1");
  const running = keepRows(NOTHING_KEPT, { live, running: "t1", away: true });
  const over = { live: ids(), running: undefined };

  it("keeps a turn that ends under a reader who scrolled up, until they are back at the end", () => {
    expect(running).toMatchObject({ turn: undefined, replies: ids() });
    const kept = keepRows(running, { ...over, away: true });
    expect(kept).toMatchObject({ turn: "t1", replies: live });
    // The next turn starting doesn't take it away either.
    const next = keepRows(kept, { live: ids("r2"), running: "t2", away: true });
    expect(next).toMatchObject({ turn: "t1", replies: live });
    expect(keepRows(next, { live: ids("r2"), running: "t2", away: false })).toMatchObject({
      turn: undefined,
      replies: ids(),
    });
  });

  it("keeps nothing for a reader at the end", () => {
    const followed = keepRows(running, { live, running: "t1", away: false });
    expect(keepRows(followed, { ...over, away: false })).toMatchObject({
      turn: undefined,
      replies: ids(),
    });
  });

  it("is the same object while nothing changes", () => {
    expect(keepRows(running, { live, running: "t1", away: true })).toBe(running);
  });
});
