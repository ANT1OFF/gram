import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { FILE_SECONDS } from "./shard-seconds.mjs";
import { dealShards, orderShard, SHARDS, secondsOf } from "./shards.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const load = (files, seconds) => files.reduce((sum, file) => sum + secondsOf(file, seconds), 0);
const project = (name, isolate = false) => ({ name, config: { isolate } });

describe("the shards of the tests", () => {
  it("start slow files first, then keep each shared project's short files together", () => {
    const server = project("server");
    const web = project("web");
    const files = [
      { project: server, seconds: 3 },
      { project: project("tools", true), seconds: 10 },
      { project: web, seconds: 4 },
      { project: server, seconds: 50 },
      { project: project("contracts"), seconds: 21 },
      { project: project("desktop", true), seconds: 6 },
      { project: server, seconds: 20 },
      { project: web, seconds: 8 },
    ];
    const ordered = orderShard(files, (file) => file.seconds);
    expect(ordered.map((file) => file.seconds)).toEqual([50, 21, 20, 3, 10, 6, 8, 4]);
  });

  it("hold each file exactly once, in the same shard whatever the order it is found in", () => {
    const files = Array.from({ length: 50 }, (_, i) => `f${i}.test.ts`);
    const seconds = Object.fromEntries(files.map((file, i) => [file, (i * 7) % 13]));
    for (const count of [1, 3, 4]) {
      const shards = dealShards(files, count, seconds);
      expect(shards).toHaveLength(count);
      expect(shards.flat().toSorted()).toEqual(files.toSorted());
      expect(dealShards(files.toReversed(), count, seconds)).toEqual(shards);
    }
  });

  it.each(["server", "git"])(
    "deals quick shared units together, keeping slow and %s files independent",
    (workspace) => {
      const units = Array.from({ length: 42 }, (_, i) => `unit-${i}.test.ts`);
      const fixtures = Array.from(
        { length: 40 },
        (_, i) => `packages/${workspace}/src/${i}.test.ts`,
      );
      const isolated = Array.from({ length: 40 }, (_, i) => `dom-${i}.test.tsx`);
      const files = [...units, ...fixtures, ...isolated];
      const shared = new Map([...units, ...fixtures].map((file) => [file, "shared"]));
      const seconds = { [units[0]]: 50, [units[1]]: 50 };
      const shards = dealShards(files, 4, seconds, false, shared);
      const paired = dealShards(files, 4, seconds, true, shared);
      for (const [withStatic, plan] of [
        [false, shards],
        [true, paired],
      ]) {
        expect(plan.flat().toSorted()).toEqual(files.toSorted());
        expect(dealShards(files.toReversed(), 4, seconds, withStatic, shared)).toEqual(plan);
      }
      expect(paired[0]).not.toContain(units[0]);
      expect(paired[0]).not.toContain(units[1]);
      const containing = (file) => shards.findIndex((shard) => shard.includes(file));
      expect(containing(units[0])).not.toBe(containing(units[1]));
      expect(new Set(units.slice(2).map(containing)).size).toBe(2);
      expect(new Set(fixtures.map(containing)).size).toBe(4);
      expect(new Set(isolated.map(containing)).size).toBe(4);
    },
  );

  it("can still spread a single shared project over all the requested shards", () => {
    const units = Array.from({ length: 200 }, (_, i) => `unit-${i}.test.ts`);
    const shared = new Map(units.map((file) => [file, "shared"]));
    for (const count of [4, 6, 10]) {
      const shards = dealShards(units, count, {}, false, shared);
      expect(shards.every((shard) => shard.length > 0)).toBe(true);
      const sizes = shards.map((shard) => shard.length);
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
      expect(shards.flat().toSorted()).toEqual(units.toSorted());
      expect(dealShards(units.toReversed(), count, {}, false, shared)).toEqual(shards);
    }
  });

  it("differ by no more than one file's time", () => {
    const seconds = { a: 90, b: 60, c: 40, d: 30, e: 20, f: 10 };
    const loads = dealShards(Object.keys(seconds), 3, seconds).map((files) => load(files, seconds));
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(10);
  });

  it("reserves half a shard for static only in a paired plan of every shard", () => {
    const files = Array.from({ length: 200 }, (_, i) => `f${i}.test.ts`);
    const paired = dealShards(files, 4, undefined, true);
    expect(paired.map((shard) => shard.length)).toEqual([32, 56, 56, 56]);
    expect(paired.flat().toSorted()).toEqual(files.toSorted());
    expect(dealShards(files.toReversed(), 4, undefined, true)).toEqual(paired);
    expect(dealShards(files, 4).map((shard) => shard.length)).toEqual(Array(4).fill(50));
    for (const count of [1, 2, 3])
      expect(dealShards(files, count, undefined, true)).toEqual(dealShards(files, count));
  });

  it("share this checkout's tests evenly", () => {
    const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
      .split("\0")
      .filter((path) => /\.test\.(ts|tsx|mjs)$/.test(path) && existsSync(`${root}${path}`));
    expect(tracked.length).toBeGreaterThan(100);
    const loads = dealShards(tracked, SHARDS).map((files) => load(files));
    expect(Math.max(...loads) / Math.min(...loads)).toBeLessThan(1.05);
    const paired = dealShards(tracked, SHARDS, undefined, true);
    expect(paired.flat().toSorted()).toEqual(tracked.toSorted());
    const adjusted = paired.map((files) => load(files));
    adjusted[0] += load(tracked) / (2 * SHARDS);
    expect(Math.max(...adjusted) / Math.min(...adjusted)).toBeLessThan(1.05);
  });

  it("have a time for no file as heavy as a shard, which would hold every other one up", () => {
    for (const [file, seconds] of Object.entries(FILE_SECONDS))
      expect(seconds, file).toBeLessThan(240);
  });
});
