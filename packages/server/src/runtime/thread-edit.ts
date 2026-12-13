import type { Thread } from "@gram/contracts";
import type * as Effect from "effect/Effect";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";

/** One thread edit, as `updateThread` takes it. */
export type ThreadEdit = Parameters<ThreadStoreShape["updateThread"]>[1];

/** Stores a thread edit, failing with `E`: `updateThread`, or a variant of it. */
export type ThreadEditWrite<E> = (edit: ThreadEdit) => Effect.Effect<Thread, E>;
