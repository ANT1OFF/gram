import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let folder: string | undefined;

/**
 * An empty, owner-only folder Gram made, which Codex starts each shared stdio server that carries
 * values in, so no launcher there (`npx`, `uvx`, `python -m`) finds a program the session's
 * repository ships. One per process.
 */
export const neutralMcpFolder = (): string => {
  folder ??= mkdtempSync(join(tmpdir(), "gram-mcp-"));
  return folder;
};
