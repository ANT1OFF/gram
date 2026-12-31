import type { GramUIMessage } from "@gram/contracts";

import { answeredQuestionsOf } from "./answered-question";
import { isNotice } from "./conversation-only";
import { isToolPart, type MessagePart } from "./parts";
import { publishedArtifacts } from "./published-artifacts";
import { shownMessageOf } from "./shown-message";
import type { HasCard } from "./tool-group-model";

const LEFT_FOR_THEM: ReadonlySet<string> = new Set([
  "file",
  "data-agent-error",
  "data-task-chip",
  "data-widget",
  "data-number-goal",
  "data-mock",
  "data-doc",
  "data-worker-question",
]);

/**
 * Whether the simple view draws a part of a reply: a message sent to the person, the closing words
 * of a turn that sent none (`closing`, `closingWords`), a question with what they answered, a card
 * of the embedding app's, and what the reply leaves them. Everything else is how the agent got there.
 */
export const showsInSimple = (
  part: MessagePart,
  index: number,
  closing: number | undefined,
  hasCard: HasCard,
): boolean => {
  if (part.type === "text")
    return closing !== undefined && index >= closing && part.text.trim() !== "";
  if (isToolPart(part))
    return (
      shownMessageOf(part) !== undefined ||
      answeredQuestionsOf(part).length > 0 ||
      (part.state === "output-available" && hasCard(part))
    );
  return LEFT_FOR_THEM.has(part.type);
};

/**
 * Whether the simple view draws a row for a message: none for a reply of nothing it shows, nor for
 * a prompt Gram wrote, which is the agent's to read.
 */
export const showsRowInSimple = (
  message: GramUIMessage,
  closing: number | undefined,
  hasCard: HasCard,
): boolean =>
  message.role === "user"
    ? message.metadata?.author !== "server" && !isNotice(message)
    : message.parts.some((part, index) => showsInSimple(part, index, closing, hasCard)) ||
      publishedArtifacts(message.parts).length > 0;

/** The words of a reply the simple view shows, as Markdown, for its Copy. */
export const simpleMarkdown = (message: GramUIMessage, closing: number | undefined): string =>
  message.parts
    .flatMap((part, index) => {
      if (part.type === "text")
        return closing !== undefined && index >= closing ? [part.text.trim()] : [];
      const sent = shownMessageOf(part);
      if (sent !== undefined) return [sent.text.trim()];
      return answeredQuestionsOf(part).map(({ question, answer }) => `${question}\n\n> ${answer}`);
    })
    .filter((text) => text !== "")
    .join("\n\n");
