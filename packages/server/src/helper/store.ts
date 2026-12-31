import type { HelperKind, HelperUsageLine, RequestId, ThreadId } from "@gram/contracts";
import type * as Effect from "effect/Effect";

/** Queue/output namespace only; consent and usage remain governed by HelperKind. */
export type HelperOutputKind = HelperKind | `${HelperKind}:${"paletteFilters" | "companionSkin"}`;

interface HelperOutputRow {
  readonly threadId: ThreadId;
  readonly kind: HelperOutputKind;
  readonly requestId?: RequestId | undefined;
  readonly scope?: string | undefined;
  readonly basis: string;
  readonly promptVersion: number;
  readonly model: string;
  readonly data: unknown;
  readonly createdAt: number;
}

interface HelperUsageDelta {
  readonly day: string;
  readonly kind: HelperKind;
  readonly model: string;
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  readonly failures: number;
}

/** What the helper scheduler keeps: its usage, its outputs and its event counters. */
export interface HelperStore {
  readonly addUsage: (delta: HelperUsageDelta) => Effect.Effect<void>;
  readonly usageOn: (day: string) => Effect.Effect<ReadonlyArray<HelperUsageLine>>;
  readonly getOutput: (
    threadId: ThreadId,
    kind: HelperOutputKind,
    requestId?: RequestId | string,
  ) => Effect.Effect<HelperOutputRow | undefined>;
  /** Stores `row` while its thread and, when scoped, pending request exist. */
  readonly putOutput: (row: HelperOutputRow) => Effect.Effect<void>;
  readonly addEvent: (
    day: string,
    kind: HelperKind,
    event: string,
    n: number,
  ) => Effect.Effect<void>;
  /** Each of `kind`'s event counters summed from UTC day `since` on. */
  readonly eventsSince: (
    since: string,
    kind: HelperKind,
  ) => Effect.Effect<Readonly<Record<string, number>>>;
}
