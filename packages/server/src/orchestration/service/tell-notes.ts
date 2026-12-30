import type { WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { WordsSource } from "../../persistence/words-sources.ts";
import type { TextKey } from "../../persistence/workspace-texts.ts";
import { withNotes } from "../outbox.ts";
import type { OrchestrationKit } from "./kit.ts";

/** A note for the next digest, with the texts of the workspace's it tells or names. */
export interface ToldNote {
  readonly text: string;
  readonly tells: ReadonlyArray<TextKey>;
}

/**
 * Has the workspace's next digest say `notes`. It then names everyone who wrote one of the texts they
 * tell, and whose words they hold besides (`holds`): marked before the notes wait and again after,
 * since a digest may take them in between.
 */
export const tellNotes = (
  { store, updateOutbox }: Pick<OrchestrationKit, "store" | "updateOutbox">,
  workspaceId: WorkspaceId,
  notes: ReadonlyArray<ToldNote>,
  holds: ReadonlyArray<WordsSource> = [],
) =>
  Effect.gen(function* () {
    if (notes.length === 0) return;
    const state = yield* store.getWorkspace(workspaceId);
    const writers = yield* store.textWriters(
      state,
      notes.flatMap(({ tells }) => tells),
    );
    const mark = store.noteWorkspaceAct(workspaceId, [...holds, ...writers]);
    yield* mark;
    yield* updateOutbox(workspaceId, (outbox) => [
      withNotes(
        outbox,
        notes.map(({ text }) => text),
      ),
      undefined,
    ]);
    yield* mark;
  });
