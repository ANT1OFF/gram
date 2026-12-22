import * as Schema from "effect/Schema";
import { MergeStrategy } from "./pr-actions.ts";

/** What a workspace's Ship button does. */
export const ShipSettings = Schema.Struct({
  /** How it merges each pull request; the repository's first allowed way when absent. */
  strategy: Schema.optionalKey(MergeStrategy),
  /** Sent to the orchestrator once they are merged: how to deploy, what to check. */
  after: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4_000))),
});
export type ShipSettings = typeof ShipSettings.Type;

/** What people decided about finished work: shared, so any window or phone ships the same. */
export const WorkSettings = Schema.Struct({
  /**
   * The pull requests a person said look good, as `<owner/repo>#<number> <head>`: a later push has
   * another head, so it wants another look. Capped at `LOOKS_GOOD_LIMIT`, the oldest dropped first.
   */
  looksGood: Schema.optionalKey(Schema.Array(Schema.String)),
  /** By workspace id. */
  ship: Schema.optionalKey(Schema.Record(Schema.String, ShipSettings)),
});
export type WorkSettings = typeof WorkSettings.Type;

export const LOOKS_GOOD_LIMIT = 200;

/** A change to `WorkSettings`: it leaves every other pull request and workspace as they are. */
export const WorkSettingsPatch = Schema.Struct({
  looksGood: Schema.optionalKey(Schema.Struct({ key: Schema.String, good: Schema.Boolean })),
  ship: Schema.optionalKey(Schema.Record(Schema.String, ShipSettings)),
});
export type WorkSettingsPatch = typeof WorkSettingsPatch.Type;

/** `entries` with `key` approved, or no longer: once each, the latest last, the oldest let go. */
export const withLooksGood = (
  entries: ReadonlyArray<string> | undefined,
  key: string,
  good: boolean,
): ReadonlyArray<string> => {
  const pr = key.slice(0, key.lastIndexOf(" ") + 1);
  const others = (entries ?? []).filter((entry) => !entry.startsWith(pr));
  return [...others, ...(good ? [key] : [])].slice(-LOOKS_GOOD_LIMIT);
};

/** `work` with one change made to it, as `applySettingsPatch` makes it. */
export const applyWorkPatch = (
  work: WorkSettings | undefined,
  { looksGood, ship }: WorkSettingsPatch,
): WorkSettings => ({
  ...work,
  ...(looksGood === undefined
    ? {}
    : { looksGood: withLooksGood(work?.looksGood, looksGood.key, looksGood.good) }),
  ...(ship === undefined ? {} : { ship: { ...work?.ship, ...ship } }),
});
