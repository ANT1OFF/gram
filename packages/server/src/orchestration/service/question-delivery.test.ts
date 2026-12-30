import type { ThreadId, UserInput, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import type { StoredWorkerQuestion } from "../outbox.ts";
import { deliverToWorker } from "./question-delivery.ts";

const lead = "lead" as ThreadId;
const held = { people: ["ada"], unknown: false, writers: ["ada"], untold: false };
const own = [{ of: lead, held }];

const carried = (closedIn: StoredWorkerQuestion["closedIn"]) => {
  const sent: Array<UserInput> = [];
  const kit = {
    findWorkspace: () => Effect.succeed({ workspace: { orchestratorThreadId: lead } }),
    store: { threadWords: () => Effect.succeed(held) },
    runtimes: {
      sendNotice: (_: ThreadId, __: string, input: UserInput) => {
        sent.push(input);
        return Effect.succeed({ steered: false, queued: false });
      },
    },
  } as unknown as Parameters<typeof deliverToWorker>[0];
  const question = { id: "WQ1", threadId: "worker", closedIn } as unknown as StoredWorkerQuestion;
  Effect.runSync(deliverToWorker(kit, "w" as WorkspaceId, question, "IMAP."));
  const { text: _, ...words } = sent[0]!;
  return words;
};

it.each([
  ["the orchestrator's agent", { wordsOf: lead }, { ownWords: own, wordsFrom: [] }],
  ["a person", { wordsBy: "bo" }, { ownWords: own, wordsFrom: [], wordsBy: ["bo"] }],
  [
    "an orchestrator before this one",
    { wordsOf: "earlier" as ThreadId },
    { wordsFrom: [lead, "earlier"] },
  ],
  ["nobody can tell who", undefined, { wordsFrom: [lead], wordsBy: [null] }],
])("carries whose words closed it: %s", (_, closedIn, expected) => {
  expect(carried(closedIn)).toEqual(expected);
});
