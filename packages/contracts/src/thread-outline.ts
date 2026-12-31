import * as Schema from "effect/Schema";
import { SlashCommand } from "./agent.ts";

/** The version of the records a deployment's object store keeps of what a message can name. */
export const THREAD_OUTLINE_VERSION = 1;

/**
 * The commands a thread's agent session last reported, kept in the deployment's object store under
 * `changes/<threadId>/commands.json` so a message can be written with the machine stopped.
 */
export const ThreadCommands = Schema.Struct({
  version: Schema.Literal(THREAD_OUTLINE_VERSION),
  commands: Schema.Array(SlashCommand),
});
export type ThreadCommands = typeof ThreadCommands.Type;

/** The names of what one folder of a thread on another machine holds. */
export const ThreadFilesFolder = Schema.Struct({
  /** The folder's path on its machine. */
  path: Schema.String,
  /** The repository it is a checkout of, as `host/owner/name`, when that is known. */
  repository: Schema.optionalKey(Schema.String),
  branch: Schema.optionalKey(Schema.String),
  /** Epoch ms these names were first read as they are here. */
  at: Schema.Number,
  /**
   * Sorted, `/`-separated and relative to the folder; a folder ends in `/`. Git-ignored files and
   * those that look like credentials (`isCredentialPath`) are left out.
   */
  names: Schema.Array(Schema.String),
  /** The folder holds more than is named here. */
  more: Schema.optionalKey(Schema.Literal(true)),
});
export type ThreadFilesFolder = typeof ThreadFilesFolder.Type;

/** The files of a thread's folders on other machines, under `changes/<threadId>/files.json`. */
export const ThreadFiles = Schema.Struct({
  version: Schema.Literal(THREAD_OUTLINE_VERSION),
  /** The thread's own folder first. */
  folders: Schema.Array(ThreadFilesFolder),
});
export type ThreadFiles = typeof ThreadFiles.Type;
