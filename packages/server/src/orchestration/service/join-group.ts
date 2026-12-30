import type { ThreadId, WorkspaceState } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { ActingPerson } from "../../embedding/person.ts";
import type { ThreadStoreShape } from "../../persistence/thread-store.ts";
import { ChangeHolds, ofPerson, wordsOfCaller } from "../../persistence/words-sources.ts";
import { regroup } from "../rules.ts";

/** Puts a worker's feature in a group, in the words of whoever asked for it: a person, or a thread. */
export const makeJoinGroup =
  (store: Pick<ThreadStoreShape, "lastTurn" | "turnMessages" | "updateWorkspace">) =>
  (state: WorkspaceState, caller: ThreadId, feature: string, group: string) =>
    Effect.gen(function* () {
      const { id, orchestratorThreadId } = state.workspace;
      const person = yield* ActingPerson;
      const by =
        person === undefined
          ? yield* wordsOfCaller(store, caller, orchestratorThreadId)
          : [ofPerson(person)];
      yield* store
        .updateWorkspace(id, (current) => {
          const before = current.groups ?? {};
          const groups = regroup(before, feature, group);
          return groups === before ? current : { ...current, groups };
        })
        .pipe(Effect.provideService(ChangeHolds, by), Effect.ignore);
    });
