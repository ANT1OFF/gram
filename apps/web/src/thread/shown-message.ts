import { sentMessageOf, type SentMessage } from "@gram/contracts";

import type { MessagePart } from "./parts";

/** The message a `message_user` call put to the person, unless it was refused or has no words yet. */
export const shownMessageOf = (part: MessagePart): SentMessage | undefined => {
  const sent = sentMessageOf(part);
  return sent === undefined || sent.state === "failed" || sent.text.trim() === ""
    ? undefined
    : sent;
};
