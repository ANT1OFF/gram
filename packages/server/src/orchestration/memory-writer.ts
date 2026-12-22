import { InvalidState } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { workerMayRead } from "./memory-filter.ts";

/** The index every orchestrator session starts from. */
export const MEMORY_INDEX = "MEMORY.md";
/**
 * The user's standing decisions, which every boot digest carries whole beside the index: rulings
 * that hold until they say otherwise, such as "visual PRs merge when green", in the user's words.
 * Not `decisions.md`, which records what was decided by anyone, the orchestrator and dreams too.
 */
export const DECISIONS_FILE = "standing-decisions.md";
/** Cap on the files of one version. */
export const MEMORY_MAX_FILES = 40;

/**
 * How a change is made. `asWorker` holds a worker to what it can see: it may change only a file
 * `workerMayRead` shows it, and only into text `workerMayRead` would still show every worker, so a
 * worker's write never touches, or becomes, what is kept from workers.
 */
export interface MemoryChangeOptions {
  readonly asWorker?: boolean;
}

export const refuse = (message: string) => new InvalidState({ message });

const keptFromWorkers = (path: string) =>
  `kept_from_workers: ${path} is kept from workers, whole or in part, by its name or its text, so only the orchestrator can change it.`;

export const keptFromWorkerReads = (path: string, reason: string) =>
  `kept_from_workers: Workers can't read ${path}: ${reason}. The orchestrator reads it in full, so ask it for what you need; the user can reword that line in the memory editor.`;

const WORKER_WRITE_UNPLAIN =
  "kept_from_workers: Every worker reads what a worker writes, so it has to be plain prose under plain front matter: no credential, token, encoded blob or `private` marker. Leave that out, or ask your orchestrator.";

export const workerMayChange = (path: string, text: string | undefined) =>
  workerMayRead(path, text) ? Effect.void : Effect.fail(refuse(keptFromWorkers(path)));

const isAuthority = (path: string) => path === DECISIONS_FILE || path === "questions.md";

const WORKER_WRITE_AUTHORITY = (path: string) =>
  `kept_from_workers: ${path} holds the user's or your orchestrator's words, so only the orchestrator changes it. Put what you found in a note of your own, or in your report's \`learned\`.`;

const WORKER_INDEX_LINES =
  "kept_from_workers: A worker only adds lines to MEMORY.md, each `- [[name]]: what it holds` on one line, and changes none already there.";

const INDEX_LINE = /^- \[\[[a-z0-9-]+(?:\/[a-z0-9-]+)*\]\]: [^\n]{1,200}$/;

const workerIndexChangeOk = (current: string | undefined, next: string): boolean => {
  const kept = (current ?? "").split("\n");
  let at = 0;
  for (const line of next.split("\n")) {
    if (at < kept.length && line === kept[at]) {
      at += 1;
      continue;
    }
    if (line.trim() !== "" && !INDEX_LINE.test(line)) return false;
  }
  return kept.slice(at).every((line) => line.trim() === "");
};

/** What a worker's index line carries, so a session booting with the index tells it apart. */
export const WORKER_LINE_LABEL = " (added by a worker)";

/** `next` with every index line a worker added beside `current` labelled as a worker's. */
export const labelWorkerLines = (current: string | undefined, next: string): string => {
  const kept = new Set((current ?? "").split("\n"));
  return next
    .split("\n")
    .map((line) =>
      kept.has(line) || !INDEX_LINE.test(line) || line.endsWith(WORKER_LINE_LABEL)
        ? line
        : `${line}${WORKER_LINE_LABEL}`,
    )
    .join("\n");
};

const workerMayWrite = (path: string, current: string | undefined, next: string | undefined) => {
  if (isAuthority(path)) return Effect.fail(refuse(WORKER_WRITE_AUTHORITY(path)));
  if (path === MEMORY_INDEX && (next === undefined || !workerIndexChangeOk(current, next)))
    return Effect.fail(refuse(WORKER_INDEX_LINES));
  return Effect.void;
};

/** What a change made of a file, held to what a worker may write when a worker made it. */
export const heldToWriter = (
  path: string,
  current: string | undefined,
  content: string,
  options: MemoryChangeOptions | undefined,
): Effect.Effect<string, InvalidState> =>
  Effect.gen(function* () {
    if (options?.asWorker !== true) return content;
    if (!workerMayRead(path, content)) return yield* refuse(WORKER_WRITE_UNPLAIN);
    yield* workerMayWrite(path, current, content);
    return path === MEMORY_INDEX ? labelWorkerLines(current, content) : content;
  });

/** Whether a worker may delete the file whose text is `current`. */
export const heldToRemover = (
  path: string,
  current: string,
  options: MemoryChangeOptions | undefined,
): Effect.Effect<void, InvalidState> =>
  options?.asWorker === true
    ? Effect.andThen(workerMayChange(path, current), workerMayWrite(path, current, undefined))
    : Effect.void;

export const memoryFull = (count: number) =>
  refuse(
    `Memory already holds ${count} files; the cap is ${MEMORY_MAX_FILES}. ` +
      "Consolidate: fold a file into another and delete it, or ask the user to start a memory update.",
  );

export const movedOn = (current: string | undefined, basedOn: string) =>
  refuse(
    `Memory is at version ${current ?? "none"}, not the ${basedOn === "" ? "empty memory" : basedOn} this was based on. ` +
      "Another version was adopted or restored in between; review against the current one.",
  );

export const changedSince = () =>
  refuse(
    "Memory files changed before adoption could commit. Nothing was adopted; review against the current memory.",
  );

/** The id after `newest`, refused once there are no more. */
export const nextVersion = (newest: string): Effect.Effect<string, InvalidState> => {
  const number = Number.parseInt(newest, 10) + 1;
  return number > 9999
    ? Effect.fail(refuse("This workspace has run out of memory versions"))
    : Effect.succeed(String(number).padStart(4, "0"));
};
