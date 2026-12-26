export declare function secondsOf(file: string, seconds?: Readonly<Record<string, number>>): number;
export declare function dealShards(
  files: readonly string[],
  count: number,
  seconds?: Readonly<Record<string, number>>,
): string[][];
