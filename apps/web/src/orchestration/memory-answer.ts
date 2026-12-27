import type { AnswerQuestionResult, ThreadId, WorkspaceId } from "@gram/contracts";
import type { QueryClient } from "@tanstack/react-query";

import type { Api } from "@/api/types";
import type { HostedSiteWord } from "@/desktop/hosted-site-grant";

import type { MemoryAsk } from "./ask-model";

/**
 * What the desktop app says of an answer to `orchestratorId` the person gives now, as it says of a
 * message (`hostedSiteWord`): to be called as they click, before anything is waited for. Loaded only
 * in the app's window; one that can't load is no word, as a failure to ask is.
 */
export const answerWord = async (
  api: Api,
  orchestratorId: ThreadId | undefined,
): Promise<HostedSiteWord> =>
  orchestratorId === undefined || globalThis.window?.gramHostedSite === undefined
    ? {}
    : import("@/desktop/hosted-site-grant")
        .then((grant) => grant.hostedSiteWord(orchestratorId, api))
        .catch(() => ({}));

/** Sends an answer to an orchestrator's open question, with the desktop app's word on it. */
export const sendMemoryAnswer = async (
  api: Api,
  { workspaceId, question: { id, text } }: MemoryAsk,
  answer: string,
  word: Promise<HostedSiteWord>,
): Promise<AnswerQuestionResult> =>
  api.answerQuestion(
    { workspaceId, ...(id === undefined ? {} : { questionId: id }), question: text, answer },
    await word,
  );

/** Reads a workspace's memory again, once an answer changed it. */
export const readMemoryAgain = (queryClient: QueryClient) => (workspaceId: WorkspaceId) =>
  void queryClient.invalidateQueries({ queryKey: ["memory", workspaceId] });
