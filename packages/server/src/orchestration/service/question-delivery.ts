import type { QuestionDelivery, ThreadId, UserInput, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { ownWordsNow } from "../../persistence/words-sources.ts";
import type { StoredWorkerQuestion } from "../outbox.ts";
import type { OrchestrationKit } from "./kit.ts";

const wordsOfAnswer = (
  store: OrchestrationKit["store"],
  holder: ThreadId,
  { closedIn }: StoredWorkerQuestion,
): Effect.Effect<Pick<UserInput, "ownWords" | "wordsBy" | "wordsFrom">> => {
  if (closedIn === undefined) return Effect.succeed({ wordsFrom: [holder], wordsBy: [null] });
  if ("wordsOf" in closedIn && closedIn.wordsOf !== holder)
    return Effect.succeed({ wordsFrom: [holder, closedIn.wordsOf] });
  return Effect.map(ownWordsNow(store, holder), (own) => ({
    ...own,
    wordsFrom: [],
    ...("wordsBy" in closedIn ? { wordsBy: [closedIn.wordsBy] } : {}),
  }));
};

/**
 * Tells a worker how its question was closed. The answer brings the words of everyone the orchestrator
 * holds: as its own agent's where that gave it, or a person did, whose words it then brings as well.
 * Where nobody can tell who closed it, it brings nobody known's.
 */
export const deliverToWorker = (
  {
    findWorkspace,
    runtimes,
    store,
  }: Pick<OrchestrationKit, "findWorkspace" | "runtimes" | "store">,
  workspaceId: WorkspaceId,
  question: StoredWorkerQuestion,
  text: string,
) =>
  Effect.gen(function* () {
    const holder = (yield* findWorkspace(workspaceId))?.workspace.orchestratorThreadId;
    const sent = yield* runtimes.sendNotice(question.threadId, `question:${question.id}`, {
      text,
      ...(holder === undefined ? {} : yield* wordsOfAnswer(store, holder, question)),
    });
    return (sent.steered ? "steered" : sent.queued ? "queued" : "sent") satisfies QuestionDelivery;
  });
