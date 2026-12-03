import * as Context from "effect/Context";

/**
 * The answer being given is a person's own: their click in Gram's window (`thread.respond`,
 * `thread.respondMany`) or in a member's window of an app Gram is mounted in. Off by default, so
 * only those entry points turn it on, and an agent's form (`QuestionRequest.personOnly`) takes no
 * other answer (`server-approvals.ts`).
 */
export const PersonsAnswer = Context.Reference<boolean>("@gram/server/PersonsAnswer", {
  defaultValue: () => false,
});
