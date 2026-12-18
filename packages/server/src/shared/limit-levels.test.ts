import { describe, expect, it } from "vitest";
import {
  decodeTold,
  encodeTold,
  foldCopyLevels,
  folderKey,
  lastInListOrder,
  LIMIT_REPEAT_MS,
  nextTold,
  NEAR_REPEAT_MS,
  type ToldLevel,
} from "./limit-levels.ts";

const MAX = 5000;
const HOUR = 60 * 60 * 1000;

const tellsFor = (counts: ReadonlyArray<number>, start = 0, from?: ToldLevel) => {
  let told = from;
  const tells: Array<string | undefined> = [];
  counts.forEach((used, n) => {
    const next = nextTold(told, used, MAX, false, start + n * HOUR);
    told = next.told;
    tells.push(next.tell);
  });
  return { tells, told };
};

describe("when a folder's limit is told", () => {
  it("doesn't tell again while the count wobbles by a few files around 80%", () => {
    expect(tellsFor([3998, 4004, 3996, 4001, 3990, 4002, 3800, 4010]).tells).toEqual([
      undefined,
      "near",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("tells again once it has dropped under 75% and risen past 80% again", () => {
    expect(tellsFor([4004, 3749, 4000]).tells).toEqual(["near", undefined, "near"]);
    expect(tellsFor([4004, 3750, 4000]).tells).toEqual(["near", undefined, undefined]);
  });

  it("tells again after a day still over, and not before", () => {
    const told = { level: "near", at: 0 } as const;
    expect(nextTold(told, 4004, MAX, false, NEAR_REPEAT_MS - 1).tell).toBeUndefined();
    const again = nextTold(told, 4004, MAX, false, NEAR_REPEAT_MS);
    expect(again).toEqual({ told: { level: "near", at: NEAR_REPEAT_MS }, tell: "near" });
    expect(nextTold(again.told, 4004, MAX, false, NEAR_REPEAT_MS + HOUR).tell).toBeUndefined();
  });

  it("tells of the limit when it crosses it after being told it was near", () => {
    expect(tellsFor([4004, 5000]).tells).toEqual(["near", "limit"]);
    expect(tellsFor([5000]).tells).toEqual(["limit"]);
  });

  it("repeats the limit sooner than nearing it, but not within its own cooldown", () => {
    expect(LIMIT_REPEAT_MS).toBeLessThan(NEAR_REPEAT_MS);
    const told = { level: "limit", at: 0 } as const;
    expect(nextTold(told, 5000, MAX, false, LIMIT_REPEAT_MS - 1).tell).toBeUndefined();
    expect(nextTold(told, 5000, MAX, false, LIMIT_REPEAT_MS).tell).toBe("limit");
  });

  it("keeps the limit told while it wobbles under it, and tells it again after falling under 95%", () => {
    expect(tellsFor([5000, 4999, 4800, 5000]).tells).toEqual([
      "limit",
      undefined,
      undefined,
      undefined,
    ]);
    const { tells, told } = tellsFor([5000, 4700, 5000]);
    expect(tells).toEqual(["limit", undefined, "limit"]);
    expect(told?.level).toBe("limit");
  });

  it("doesn't tell that a folder cleared of its limit is near it", () => {
    const { tells, told } = tellsFor([5000, 4500, 4200]);
    expect(tells).toEqual(["limit", undefined, undefined]);
    expect(told).toEqual({ level: "near", at: 0 });
  });

  it("forgets what it told once under 75%", () => {
    expect(tellsFor([5000, 3000]).told).toBeUndefined();
  });

  it("holds a copy refused a write for want of room at the limit, whatever it counts", () => {
    const first = nextTold(undefined, 10, MAX, true, 0);
    expect(first.tell).toBe("limit");
    expect(nextTold(first.told, 10, MAX, true, HOUR).tell).toBeUndefined();
  });
});

describe("what is kept of a folder's limit", () => {
  it("reads back what it wrote", () => {
    const told = { level: "limit", at: 1_765_000_000_000 } as const;
    expect(decodeTold(encodeTold(told))).toEqual(told);
    expect(encodeTold(undefined)).toBe("ok");
    expect(decodeTold("ok")).toBeUndefined();
  });

  it("folds what was kept per copy into one level per folder, the highest", () => {
    const told = new Map([
      ["files server ws-1", "near"],
      ["files 6d2d31 ws-1", "limit"],
      ["files 6d2d32 ws-1", "near"],
      ["bytes 6d2d31 ws-2", "near"],
      ["held 6d2d31 ws-1", "s:.env"],
      ["tidy server ws-1", "x"],
    ]);
    expect(foldCopyLevels(told, 7)).toBe(true);
    expect(Object.fromEntries(told)).toEqual({
      [folderKey("files", "ws-1")]: "limit 7",
      [folderKey("bytes", "ws-2")]: "near 7",
      "held 6d2d31 ws-1": "s:.env",
      "tidy server ws-1": "x",
    });
    expect(foldCopyLevels(told, 8)).toBe(false);
  });
});

describe("the last file a copy at its limit carries", () => {
  it("is the last in the order a copy lists, folder by folder", () => {
    expect(lastInListOrder(["a.txt", "a/z.md", "b/c.md", "b.md"])).toBe("b.md");
    expect(lastInListOrder(["a/z.md", "a.txt"])).toBe("a.txt");
    expect(lastInListOrder([])).toBeUndefined();
  });
});
