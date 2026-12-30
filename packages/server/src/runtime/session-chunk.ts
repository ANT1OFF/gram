import type { GramUIMessageChunk } from "@gram/contracts";

/** `chunk` without the fields only Gram sets: who wrote or sent its message, and what it continues. */
export const withoutSender = (chunk: GramUIMessageChunk): GramUIMessageChunk => {
  if (!("messageMetadata" in chunk) || chunk.messageMetadata === undefined) return chunk;
  const metadata = chunk.messageMetadata as Record<string, unknown>;
  if (
    !("author" in metadata) &&
    !("sentBy" in metadata) &&
    !("wordsFrom" in metadata) &&
    !("wordsBy" in metadata) &&
    !("ownWords" in metadata) &&
    !("quotesOthers" in metadata) &&
    !("fromOutside" in metadata) &&
    !("continues" in metadata)
  )
    return chunk;
  const {
    author: _author,
    sentBy: _sentBy,
    wordsFrom: _wordsFrom,
    wordsBy: _wordsBy,
    ownWords: _ownWords,
    quotesOthers: _quotesOthers,
    fromOutside: _fromOutside,
    continues: _continues,
    ...rest
  } = metadata;
  return { ...chunk, messageMetadata: rest };
};
