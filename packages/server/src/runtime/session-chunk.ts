import type { GramUIMessageChunk } from "@gram/contracts";

/** `chunk` without the fields only Gram sets: who wrote or sent its message, and what it continues. */
export const withoutSender = (chunk: GramUIMessageChunk): GramUIMessageChunk => {
  if (!("messageMetadata" in chunk) || chunk.messageMetadata === undefined) return chunk;
  const metadata = chunk.messageMetadata as Record<string, unknown>;
  if (
    !("author" in metadata) &&
    !("sentBy" in metadata) &&
    !("wordsFrom" in metadata) &&
    !("quotesOthers" in metadata) &&
    !("continues" in metadata)
  )
    return chunk;
  const {
    author: _author,
    sentBy: _sentBy,
    wordsFrom: _wordsFrom,
    quotesOthers: _quotesOthers,
    continues: _continues,
    ...rest
  } = metadata;
  return { ...chunk, messageMetadata: rest };
};
