import { open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { errnoCode, hidesText } from "@gram/contracts";
import { repositoryOfIdentity } from "./repos.ts";

export const MAX_SCRIPT_BYTES = 64 * 1024;

export type SavedSetup =
  | { readonly status: "saved"; readonly script: string }
  | { readonly status: "invalid"; readonly reason: string };

/** `GRAM_HOST_WORKTREE_SETUPS` from the host's launch configuration: an absolute folder. */
export const savedSetupsFrom = (env: NodeJS.ProcessEnv): { readonly savedSetups?: string } => {
  const folder = env["GRAM_HOST_WORKTREE_SETUPS"];
  return folder === undefined || !isAbsolute(folder) ? {} : { savedSetups: folder };
};

const invalid = (reason: string): SavedSetup => ({ status: "invalid", reason });

/**
 * The setup script the host's provider saved for the repository a clone identity names, at
 * `<folder>/<host>/<owner>/<name>/setup` in lower case. Undefined: none is saved, so the
 * repository's own setup decides.
 */
export const savedSetupFor = async (
  folder: string,
  identity: string | undefined,
): Promise<SavedSetup | undefined> => {
  const repository = identity === undefined ? undefined : repositoryOfIdentity(identity);
  if (repository === undefined || repository.split("/").some((part) => /^\.*$/.test(part)))
    return undefined;
  let bytes: Buffer;
  try {
    const file = await open(join(folder, ...repository.split("/"), "setup"), "r");
    try {
      const { bytesRead, buffer } = await file.read(Buffer.alloc(MAX_SCRIPT_BYTES + 1));
      bytes = buffer.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  } catch (error) {
    const code = errnoCode(error);
    return code === "ENOENT" || code === "ENOTDIR"
      ? undefined
      : invalid("The saved setup script could not be read.");
  }
  if (bytes.length > MAX_SCRIPT_BYTES) return invalid("The saved setup script exceeds 64 KiB.");
  const script = bytes.toString("utf8");
  if (script.includes("\0") || !Buffer.from(script).equals(bytes))
    return invalid("The saved setup script must be UTF-8 text.");
  if (hidesText(script))
    return invalid("The saved setup script contains characters Gram cannot show faithfully.");
  return { status: "saved", script };
};
