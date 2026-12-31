import * as Schema from "effect/Schema";
import { CodexHome } from "./codex-home.ts";
import { isLocalHost } from "./hosts.ts";
import { HostId, TurnId } from "./ids.ts";

const MoveContinuation = Schema.Struct({
  turnId: TurnId,
  hostId: HostId,
  at: Schema.Number,
  saved: Schema.Boolean,
  words: Schema.optionalKey(Schema.String),
  background: Schema.optionalKey(Schema.Literal(true)),
});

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

const KEPT_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The most earlier moves a thread can still owe the machines they left (`earlierHeld`). */
export const EARLIER_HELD_MAX = 4;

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
  /**
   * Owed to the machine it left, once a session of the thread is open where it is now: its
   * folders there are removed (each with the commit its work was kept at, which a folder on this
   * computer must still be as before it is), and its conversation's files when they were carried. Written with
   * the switch and dropped once done, so a server that stops in between still does it. Absent
   * for a machine that was gone: what a lost disk still holds is never removed by a move.
   */
  sourceHeld: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        cwd: Schema.String.check(Schema.isMaxLength(4096)),
        repoRoot: Schema.String.check(Schema.isMaxLength(4096)),
        commit: Schema.optionalKey(Schema.String.check(Schema.isPattern(KEPT_COMMIT))),
      }),
    ).check(Schema.isMaxLength(16)),
  ),
  /**
   * What earlier moves still owe the machines they left, when the thread moved on before a session
   * of it opened where they took it: paid as `sourceHeld` is, once a session is open where it is
   * now. `session` is the conversation those moves carried away, whose files go too.
   */
  earlierHeld: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        fromHost: HostId,
        folders: Schema.Array(
          Schema.Struct({
            cwd: Schema.String.check(Schema.isMaxLength(4096)),
            repoRoot: Schema.String.check(Schema.isMaxLength(4096)),
            commit: Schema.optionalKey(Schema.String.check(Schema.isPattern(KEPT_COMMIT))),
          }),
        ).check(Schema.isMaxLength(16)),
        session: Schema.optionalKey(CarriedSessionRef),
      }),
    ).check(Schema.isMaxLength(EARLIER_HELD_MAX)),
  ),
  /**
   * The folders the move made on this computer, by path, untrusted until the user trusts them
   * (`arrivedUntrusted`). Never one already untrusted where it came from (a fork's pull request
   * head), and never a folder the thread is put in later: only these are trusted by the user's
   * `thread.trustFolder`.
   */
  arrived: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxLength(4096))).check(Schema.isMaxLength(16)),
  ),
  /**
   * The conversation's main file a move up from this computer left in the person's own CLI home
   * here, as it was then: a move back sets exactly that file aside for the newer one.
   */
  leftHere: Schema.optionalKey(
    Schema.Struct({
      name: Schema.String.check(Schema.isMaxLength(1024)),
      sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
    }),
  ),
  /**
   * The provider took the hand-over and moved none of the branches named: a branch the worker
   * pushed from the machine it left may be refused from here.
   */
  handedNone: Schema.optionalKey(Schema.Literal(true)),
  /**
   * Owed to the machines' provider, where it is told of moves: the worker came from `machine`
   * (its `seat` there), and these branches go with it, by repository as `host/owner/name`.
   * Written with the switch and dropped once the provider took it, so it is asked again until
   * then; `failed` is the provider's refusal, after which it is not asked again. `up`: the worker
   * came from this computer, and its one branch is given to the machine it moved to at `head`,
   * the commit this computer last knew the branch at, on the signed-in person's word.
   */
  handOver: Schema.optionalKey(
    Schema.Struct({
      machine: Schema.String.check(Schema.isMaxLength(200)),
      seat: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
      branches: Schema.Array(
        Schema.Struct({
          repository: Schema.String.check(Schema.isMaxLength(512)),
          branch: Schema.String.check(Schema.isMaxLength(255)),
          head: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/))),
          /**
           * Moved up: the open pull request whose head the branch is, as GitHub had it at `head`,
           * for a provider that proves the branch on GitHub's own record before the new machine
           * pushes it. Absent: the branch alone, on this computer's own proof.
           */
          pullRequest: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
        }),
      ).check(Schema.isMaxLength(16)),
      up: Schema.optionalKey(Schema.Literal(true)),
      /**
       * Moved up with a pull request's branch: this computer's clone the branch is in, where it
       * is read again before each send.
       */
      clone: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4096))),
      failed: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(400))),
    }),
  ),
});
export type ThreadRelocated = typeof ThreadRelocated.Type;

/** The last worker move and any interrupted turn waiting for dispatch on a replacement machine. */
export const ThreadMoveFields = {
  relocated: Schema.optionalKey(ThreadRelocated),
  moveContinuation: Schema.optionalKey(MoveContinuation),
};

interface TrustedFolder {
  readonly path: string;
  readonly hostId?: HostId | undefined;
  readonly untrusted?: boolean | undefined;
}

const arrivedHere = (relocated: ThreadRelocated | undefined, folder: TrustedFolder): boolean =>
  isLocalHost(folder) &&
  folder.untrusted === true &&
  (relocated?.arrived ?? []).includes(folder.path);

/**
 * Whether a folder of the thread on this computer is one a move made here (`relocated.arrived`)
 * and is untrusted until the user trusts it (`thread.trustFolder`): its sessions open without the
 * folder's own hooks, allow rules and MCP servers. A folder untrusted for another reason, a fork's
 * pull request head, isn't, whether the thread was put in it later or it was untrusted already
 * where it came from.
 */
export const arrivedUntrusted = (thread: {
  readonly relocated?: ThreadRelocated | undefined;
  readonly checkout: TrustedFolder;
  readonly extraCheckouts?: ReadonlyArray<TrustedFolder> | undefined;
}): boolean =>
  [thread.checkout, ...(thread.extraCheckouts ?? [])].some((folder) =>
    arrivedHere(thread.relocated, folder),
  );

const trusted = <C extends TrustedFolder>(relocated: ThreadRelocated | undefined, folder: C): C =>
  arrivedHere(relocated, folder) ? { ...folder, untrusted: false } : folder;

/** `thread` with the folders a move made on this computer trusted (`arrivedUntrusted`), only those. */
export const withArrivedTrusted = <
  T extends {
    readonly relocated?: ThreadRelocated | undefined;
    readonly checkout: TrustedFolder;
    readonly extraCheckouts?: ReadonlyArray<TrustedFolder> | undefined;
  },
>(
  thread: T,
): T => {
  if (!arrivedUntrusted(thread)) return thread;
  return {
    ...thread,
    checkout: trusted(thread.relocated, thread.checkout),
    ...(thread.extraCheckouts === undefined
      ? {}
      : { extraCheckouts: thread.extraCheckouts.map((each) => trusted(thread.relocated, each)) }),
  };
};
