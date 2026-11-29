import * as Schema from "effect/Schema";
import { CodexHome } from "./codex-home.ts";
import { HostId } from "./ids.ts";

/**
 * Carrying an agent's own session to another machine (docs/design/move-a-worker.md): the files
 * its CLI keeps of one conversation, read on the machine the thread leaves and placed on the one
 * it moves to, so the CLI resumes the same conversation there. They are opaque bytes: no side
 * parses or rewrites them.
 */

/** The agents whose session a host can carry. */
export const CarriedAgent = Schema.Literals(["claude", "codex"]);
export type CarriedAgent = typeof CarriedAgent.Type;

/** The most one `host.sessionCarry.read` or `.write` carries. */
export const SESSION_CARRY_PART_BYTES = 4 * 2 ** 20;
/** The most a session's files may hold together: past it the session isn't carried. */
export const SESSION_CARRY_MAX_BYTES = 64 * 2 ** 20;
/** The most files of one session. */
export const SESSION_CARRY_MAX_FILES = 2048;

const ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;
const SEGMENT = /^[A-Za-z0-9._-]{1,200}$/;
const NAME_MAX = 1024;
const DEPTH_MAX = 8;

/** Whether `id` is a session id an agent makes: what every name here is held to. */
export const isCarriedSessionId = (id: string): boolean => ID.test(id);

const segmentsOf = (name: string): ReadonlyArray<string> | undefined => {
  if (name.length === 0 || name.length > NAME_MAX) return undefined;
  const parts = name.split("/");
  if (parts.length > DEPTH_MAX) return undefined;
  return parts.every((part) => SEGMENT.test(part) && part !== "." && part !== "..")
    ? parts
    : undefined;
};

const CODEX_DAY = [/^\d{4}$/, /^\d{2}$/, /^\d{2}$/] as const;

/**
 * Whether `name` is a file of the session `sessionId`, by its path under the agent's sessions
 * folder with `/` between parts. Claude Code: `<id>.jsonl`, or anything under `<id>/`. Codex:
 * `YYYY/MM/DD/rollout-<time>-<id>.jsonl`. Every other name is refused by both ends, so a carry
 * never reads or writes another session's file, a settings file or a sign-in.
 */
export const isCarriedFileOf = (agent: CarriedAgent, sessionId: string, name: string): boolean => {
  if (!isCarriedSessionId(sessionId)) return false;
  const parts = segmentsOf(name);
  if (parts === undefined) return false;
  if (agent === "claude") {
    if (parts.length === 1) return parts[0] === `${sessionId}.jsonl`;
    return parts[0] === sessionId;
  }
  if (parts.length !== 4) return false;
  const file = parts[3]!;
  return (
    CODEX_DAY.every((shape, at) => shape.test(parts[at]!)) &&
    file.startsWith("rollout-") &&
    file.endsWith(`-${sessionId}.jsonl`)
  );
};

/** One file of a session: its name under the sessions folder, its size and its digest. */
export const CarriedFile = Schema.Struct({
  name: Schema.String.check(Schema.isMaxLength(NAME_MAX)),
  size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
});
export type CarriedFile = typeof CarriedFile.Type;

/** Which session, of which agent, for which folder. `home` is a Codex session's. */
export const CarriedSessionRef = Schema.Struct({
  agent: CarriedAgent,
  sessionId: Schema.String.check(Schema.isMaxLength(64)),
  /** The thread's folder on the host asked: what Claude Code files the session under. */
  cwd: Schema.String.check(Schema.isMaxLength(4096)),
  home: Schema.optionalKey(CodexHome),
});
export type CarriedSessionRef = typeof CarriedSessionRef.Type;

/** How a move's session came to the machine the thread now runs on. */
export const MovedSession = Schema.Literals(["carried", "rebuilt"]);
export type MovedSession = typeof MovedSession.Type;

/**
 * `Thread.relocated`: the thread was moved here from another machine (`move_worker`), with its
 * folders and, when `session` is `carried`, its agent's own conversation. Kept from the move on,
 * and replaced by the next one.
 */
export const ThreadRelocated = Schema.Struct({
  /** The machine it left, by the name it had then. */
  from: Schema.String.check(Schema.isMaxLength(200)),
  fromHost: HostId,
  /** Its folder there. */
  fromPath: Schema.String.check(Schema.isMaxLength(4096)),
  /** The machine it came to, by name. */
  to: Schema.String.check(Schema.isMaxLength(200)),
  /** Epoch ms of the switch. */
  at: Schema.Number,
  session: MovedSession,
  /** Why the session wasn't carried, in Gram's words. */
  sessionNote: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(400))),
  /**
   * The machine it left was gone, so its work is as last kept (`workSavedAt`, epoch ms, absent
   * when the remote's branch held all of it) and nothing was asked of that machine.
   */
  sourceGone: Schema.optionalKey(Schema.Literal(true)),
  workSavedAt: Schema.optionalKey(Schema.Number),
  /** What didn't come with it, for the agent's note, in Gram's words. */
  omitted: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxLength(400))).check(Schema.isMaxLength(16)),
  ),
  /** The caller's own key for the move: the same key asked again is the same move. */
  key: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
  /** The agent was told at the start of a turn. Absent until then. */
  told: Schema.optionalKey(Schema.Literal(true)),
});
export type ThreadRelocated = typeof ThreadRelocated.Type;
