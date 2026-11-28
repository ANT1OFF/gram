import {
  type MemoryQuestion,
  splitPreviewTarget,
  type WorkerQuestion,
  type WorkspaceId,
} from "@gram/contracts";
import { isInside } from "@gram/git";
import * as Effect from "effect/Effect";

/** Where a workspace's saved questions are read: its workers' and its orchestrator's. */
export interface SavedQuestions {
  readonly ledger: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<{ readonly questions?: ReadonlyArray<WorkerQuestion> | undefined }, unknown>;
  readonly memoryQuestions: {
    readonly list: (workspaceId: WorkspaceId) => Effect.Effect<readonly MemoryQuestion[], unknown>;
  };
}

type Named = Pick<MemoryQuestion, "options" | "mock" | "refs">;

const pathsOf = (question: Named): ReadonlyArray<string> =>
  [
    ...(question.options ?? []).flatMap((option) => [option.image, option.preview]),
    question.mock,
    ...(question.refs ?? []),
  ]
    .filter((path): path is string => path !== undefined && path !== "")
    .map((path) => splitPreviewTarget(path).path);

/**
 * Whether a saved question of `workspaceId`, a worker's or the orchestrator's, open or closed,
 * names a path in `published`: what makes a published copy batch a question's, so it is never
 * removed. A store that can't be read counts as naming it, so a doubt never removes a copy.
 */
export const savedQuestionNames =
  (saved: SavedQuestions) =>
  (workspaceId: WorkspaceId, published: string): Effect.Effect<boolean> =>
    Effect.all([
      saved.ledger(workspaceId).pipe(Effect.map((ledger) => ledger.questions ?? [])),
      saved.memoryQuestions.list(workspaceId),
    ]).pipe(
      Effect.map(([workers, own]) =>
        [...workers, ...own].some((question) =>
          pathsOf(question).some((path) => isInside(published, path)),
        ),
      ),
      Effect.orElseSucceed(() => true),
    );
