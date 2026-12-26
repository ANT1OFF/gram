import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { SHARDS } from "./parts.mjs";
import { FILE_SECONDS } from "./shard-seconds.mjs";
import { dealShards, secondsOf } from "./shards.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const load = (files, seconds) => files.reduce((sum, file) => sum + secondsOf(file, seconds), 0);

describe("the shards of the tests", () => {
  it("hold each file exactly once, in the same shard whatever the order it is found in", () => {
    const files = Array.from({ length: 50 }, (_, i) => `f${i}.test.ts`);
    const seconds = Object.fromEntries(files.map((file, i) => [file, (i * 7) % 13]));
    for (const count of [1, 3, 10]) {
      const shards = dealShards(files, count, seconds);
      expect(shards).toHaveLength(count);
      expect(shards.flat().toSorted()).toEqual(files.toSorted());
      expect(dealShards(files.toReversed(), count, seconds)).toEqual(shards);
    }
  });

  it("differ by no more than one file's time", () => {
    const seconds = { a: 90, b: 60, c: 40, d: 30, e: 20, f: 10 };
    const loads = dealShards(Object.keys(seconds), 3, seconds).map((files) => load(files, seconds));
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(10);
  });

  it("share this checkout's tests evenly", () => {
    const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
      .split("\0")
      .filter((path) => /\.test\.(ts|tsx|mjs)$/.test(path) && existsSync(`${root}${path}`));
    expect(tracked.length).toBeGreaterThan(100);
    const loads = dealShards(tracked, SHARDS).map((files) => load(files));
    expect(Math.max(...loads) / Math.min(...loads)).toBeLessThan(1.05);
  });

  it("have a time for no file as heavy as a shard, which would hold every other one up", () => {
    for (const [file, seconds] of Object.entries(FILE_SECONDS))
      expect(seconds, file).toBeLessThan(240);
  });
});
