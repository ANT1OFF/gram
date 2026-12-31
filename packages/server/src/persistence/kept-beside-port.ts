import * as Context from "effect/Context";
import type { KeptRow } from "./kept-rows.ts";

/** Where rows that are no table of the server's database are kept; nowhere without a store. */
export const KeptBeside = Context.Reference<((rows: ReadonlyArray<KeptRow>) => void) | undefined>(
  "@gram/server/KeptBeside",
  { defaultValue: () => undefined },
);
