import type { TestSpecification } from "vitest/node";

export declare const SHARDS: number;
export declare function secondsOf(file: string, seconds?: Readonly<Record<string, number>>): number;
export declare function orderShard(
  files: readonly TestSpecification[],
  seconds: (file: TestSpecification) => number,
): TestSpecification[];
export declare function dealShards(
  files: readonly string[],
  count: number,
  seconds?: Readonly<Record<string, number>>,
  pairedStatic?: boolean,
  shared?: ReadonlyMap<string, string>,
): string[][];
