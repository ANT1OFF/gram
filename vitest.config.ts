import { relative, sep } from "node:path";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

import { dealShards, orderShard, secondsOf } from "./tools/check/shards.mjs";

const root = import.meta.dirname;
const pathOf = (spec: TestSpecification) => relative(root, spec.moduleId).split(sep).join("/");

/** Deals CI's shards by how long each file takes, and starts the longest file first. */
class ShardsBySeconds extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const pairedStatic = process.env["GRAM_PAIRED_STATIC"] === "true";
    const paths = [...new Set(files.map(pathOf))];
    const shared = new Map(
      files
        .filter((spec) => !spec.project.config.isolate)
        .map((spec) => [pathOf(spec), spec.project.name]),
    );
    const mine = new Set(dealShards(paths, count, undefined, pairedStatic, shared)[index - 1]);
    return files.filter((spec) => mine.has(pathOf(spec)));
  }

  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    // oxlint-disable-next-line unicorn/no-array-sort -- Vitest's method, not the array's.
    if (this.ctx.config.shard === undefined) return super.sort(files);
    return orderShard(files, (file) => secondsOf(pathOf(file)));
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
