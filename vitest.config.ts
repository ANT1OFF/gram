import { relative, sep } from "node:path";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

import { dealShards, secondsOf } from "./tools/check/shards.mjs";

const root = import.meta.dirname;
const pathOf = (spec: TestSpecification) => relative(root, spec.moduleId).split(sep).join("/");

/** Deals CI's shards by how long each file takes, and starts the longest file first. */
class ShardsBySeconds extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const mine = new Set(dealShards([...new Set(files.map(pathOf))], count)[index - 1]);
    return files.filter((spec) => mine.has(pathOf(spec)));
  }

  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    // oxlint-disable-next-line unicorn/no-array-sort -- Vitest's method, not the array's.
    if (this.ctx.config.shard === undefined) return super.sort(files);
    return files.toSorted((a, b) => secondsOf(pathOf(b)) - secondsOf(pathOf(a)));
  }
}

export default defineConfig({
  test: {
    sequence: { sequencer: ShardsBySeconds },
    projects: [
      "apps/*/vitest.config.{ts,mts}",
      "packages/*/vitest.config.ts",
      "tools/vitest.config.ts",
    ],
  },
});
