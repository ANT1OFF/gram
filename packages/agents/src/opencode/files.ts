import { stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { UserInput } from "@gram/contracts";
import type { OpenCodeFile } from "./protocol.ts";

const SENT_MAX = 10 * 1024 * 1024;
const TEXT_MAX = 100 * 1024;

const sentLimit = (mediaType: string | undefined): number => {
  if (mediaType === undefined) return 0;
  if (mediaType.startsWith("image/") || mediaType === "application/pdf") return SENT_MAX;
  return mediaType.startsWith("text/") || mediaType === "application/json" ? TEXT_MAX : 0;
};

/**
 * A message as OpenCode takes it: pictures, PDFs and short text files go with it, and any other
 * attachment is named by its path, which the agent opens with its own tools.
 */
export const promptOf = async (
  input: UserInput,
): Promise<{ readonly text: string; readonly files: ReadonlyArray<OpenCodeFile> }> => {
  const files: Array<OpenCodeFile> = [];
  const named: Array<string> = [];
  for (const { path, name, mediaType } of input.attachments ?? []) {
    const size = await stat(path).then(
      (found) => (found.isFile() ? found.size : Infinity),
      () => Infinity,
    );
    if (size <= sentLimit(mediaType))
      files.push({
        uri: pathToFileURL(path).href,
        ...(name === undefined ? {} : { name }),
      });
    else named.push(path);
  }
  return {
    text: named.length === 0 ? input.text : `${input.text}\n\n(Attached: ${named.join(", ")})`,
    files,
  };
};
