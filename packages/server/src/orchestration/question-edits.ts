import { AppToolError, QUESTIONS_FILE, type WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { memoryRevision } from "./memory.ts";
import { refusal } from "./rules.ts";
import type { MemoryQuestionsShape } from "./service/memory-questions.ts";

/**
 * Refuses a memory tool's change to `questions.md`. The file is a view Gram writes from its store of
 * the orchestrator's questions (`service/memory-questions.ts`), so a change to it would settle
 * nothing: a question is asked, reopened and closed with the question tools, which change the
 * store, and every open one waits on the user in the Inbox. Nothing is written.
 */
export const questionsFileRefusal = (tool: string) =>
  new AppToolError({
    tool,
    message: refusal(
      "not_allowed",
      `Nothing was written: Gram writes ${QUESTIONS_FILE} from its record of your questions, so a ${tool} of it would change nothing. Ask or reword one with \`ask_user\` (a closed one's \`id\` reopens it), settle one with \`close_question\`, and read one older than the file holds with \`memory_read\` and \`question\`. A recap or log of questions already answered belongs in another note, such as decisions.md.`,
    ),
  });

/** Whether a memory path is `questions.md`, however a case-insensitive disk would spell it. */
export const isQuestionsFile = (path: string): boolean => path.toLowerCase() === QUESTIONS_FILE;

/**
 * `memory_read` of `questions.md` by the orchestrator, from the store: the file as the store writes
 * it, or with `question` the questions with that id or those words, older ones the file has no room
 * for included. `undefined` for any other read, which reads memory.
 */
export const readQuestions = (
  questions: Pick<MemoryQuestionsShape, "view" | "find">,
  workspaceId: WorkspaceId,
  read: {
    readonly asWorker: boolean;
    readonly path: string;
    readonly question?: string | undefined;
  },
) =>
  Effect.gen(function* () {
    const { asWorker, path, question } = read;
    const ours = !asWorker && isQuestionsFile(path);
    if (question !== undefined) {
      if (!ours) {
        return yield* new AppToolError({
          tool: "memory_read",
          message: `\`question\` reads the orchestrator's ${QUESTIONS_FILE}; leave it out to read ${path}.`,
        });
      }
      const found = yield* questions.find(workspaceId, question);
      const content =
        found.found === 0 ? `No question in Gram's record matches "${question}".` : found.content;
      return { path, question, found: found.found, content };
    }
    if (!ours) return undefined;
    const view = yield* questions.view(workspaceId);
    return view === undefined ? undefined : { path, content: view, revision: memoryRevision(view) };
  });
