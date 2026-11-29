import { AgentUnavailable } from "@gram/contracts";
import { existsSync } from "node:fs";
import type { CodexRpcError } from "./rpc.ts";

/** A call to Codex that failed, as why its session can't start or go on: `what`, then its words. */
export const unavailable = (what: string) => (error: CodexRpcError) =>
  new AgentUnavailable({
    agent: "codex",
    reason: "startup-failed",
    message: `${what}: ${error.message}`,
  });

/** `unavailable`, naming which of `paths` is missing when Codex said only that a file is. */
export const unavailableNaming =
  (what: string, paths: ReadonlyArray<string>) =>
  (error: CodexRpcError): AgentUnavailable => {
    const failed = unavailable(what)(error);
    if (!error.message.includes("No such file or directory")) return failed;
    const missing = paths.filter((path) => !existsSync(path));
    return missing.length === 0
      ? failed
      : new AgentUnavailable({
          agent: failed.agent,
          ...(failed.reason === undefined ? {} : { reason: failed.reason }),
          message: `${failed.message}; missing ${missing.join(", ")}`,
        });
  };

/**
 * Why a thread couldn't be opened. Resuming one whose rollout file isn't in the home is told apart
 * from every other failure (`session-not-found`): the conversation is not on this machine, as when
 * its thread moved here or the disk is another, which the runtime answers as it does Claude
 * Code's "No conversation found", with a new session given the recent turns. A fork of a thread
 * that isn't there is no such thing.
 */
export const threadNotOpened =
  (resuming: boolean, paths: ReadonlyArray<string>) =>
  (error: CodexRpcError): AgentUnavailable =>
    resuming && /no rollout found/i.test(error.message)
      ? new AgentUnavailable({
          agent: "codex",
          reason: "session-not-found",
          message: `Codex couldn't open the thread: ${error.message}`,
        })
      : unavailableNaming("Codex couldn't open the thread", paths)(error);
