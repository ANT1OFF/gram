import { resolve } from "node:path";

/**
 * `<dataDir>/conversation-files`: a folder per reply, outside any thread's, so a worker that closes
 * as soon as it replied leaves the host its files.
 */
export const replyFilesDir = (dataDir: string): string => resolve(dataDir, "conversation-files");
