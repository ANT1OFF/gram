import {
  type Checkout,
  type FsFile,
  type Thread,
  hostOf,
  InvalidState,
  isLocalHost,
  type NotFound,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { samePath } from "@gram/git";
import * as Option from "effect/Option";
import { basename, join } from "node:path";
import { type OutsideGate, readFilePreview, readPreview } from "../fs/files.ts";
import type { WorkerHostsShape } from "../host/worker-host.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";

/**
 * The files a repo's own rules are read from, first found wins: what Claude, Codex and OpenCode
 * load from their working directory, and never from a folder they were only given beside it.
 */
export const RULES_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

/** At most this many characters of one attached repo's rules go into its session. */
export const REPO_RULES_CHARS = 8_000;

/** At most this many characters of all attached repos' rules together. */
export const ATTACHED_RULES_CHARS = 20_000;

/** The largest rules file read at all; a larger one is only named. */
export const RULES_READ_BYTES = 256 * 1024;

/** How long a session's open waits for its attached repos' rules before it opens without them. */
export const ATTACHED_RULES_WAIT_MS = 5_000;

/** A repo a thread works in beside its working directory: its name and its worktree. */
export interface AttachedRepo {
  readonly name: string;
  readonly path: string;
}

/** An attached repo's rules file as read; `text` is absent when it couldn't be shown (binary, too large). */
export interface RepoRules {
  readonly repo: AttachedRepo;
  readonly file: string;
  readonly text?: string | undefined;
}

/** Reads `path` inside `root`, on the machine the root is on, with the Files panel's containment. */
export type ReadContained = (
  path: string,
  root: string,
) => Effect.Effect<FsFile, NotFound | InvalidState>;

/** The repo's first rules file, or none when it has none or its machine can't be read. */
export const readRepoRules = (
  repo: AttachedRepo,
  read: ReadContained,
): Effect.Effect<RepoRules | undefined> =>
  Effect.gen(function* () {
    for (const name of RULES_FILES) {
      const file = join(repo.path, name);
      const found = yield* read(file, repo.path).pipe(
        Effect.map((preview): FsFile | "none" | "unreadable" => preview),
        Effect.catchTag("NotFound", () => Effect.succeed("none" as const)),
        Effect.catchTag("InvalidState", () => Effect.succeed("unreadable" as const)),
      );
      if (found === "unreadable") return undefined;
      if (found === "none") continue;
      return { repo, file, text: found.binary ? undefined : found.content };
    }
    return undefined;
  });

const cutAt = (text: string, limit: number): string => {
  const head = text.slice(0, limit);
  const line = head.lastIndexOf("\n");
  return line > limit / 2 ? head.slice(0, line) : head;
};

/**
 * What a session is told of the rules of the repos it works in beyond its working directory, which
 * its harness doesn't load: each under "Rules for <repo> at <path>", cut to `REPO_RULES_CHARS`
 * each and `ATTACHED_RULES_CHARS` in all, naming the file so the agent reads what was cut.
 */
export const attachedRulesNote = (
  rules: ReadonlyArray<RepoRules>,
  limits: { readonly perRepo: number; readonly total: number } = {
    perRepo: REPO_RULES_CHARS,
    total: ATTACHED_RULES_CHARS,
  },
): string | undefined => {
  if (rules.length === 0) return undefined;
  let left = limits.total;
  const sections = rules.map(({ repo, file, text }) => {
    const heading = `Rules for ${repo.name} at ${repo.path}, from ${file}:`;
    const room = Math.min(limits.perRepo, left);
    const body = text?.trim() ?? "";
    if (body === "" || room < 200)
      return `${heading}\nNot shown here. Read ${file} before you work in ${repo.name}.`;
    const shown = body.length > room ? cutAt(body, room) : body;
    left -= shown.length;
    return [
      heading,
      shown,
      shown.length < body.length
        ? `[Cut at ${shown.length} of ${body.length} characters. Read the rest in ${file}.]`
        : undefined,
      `(End of ${repo.name}'s rules.)`,
    ]
      .filter((part) => part !== undefined)
      .join("\n");
  });
  return [
    "The other repos you work in have rules of their own, which your harness doesn't load. Follow each one's rules for work in it.",
    ...sections,
  ].join("\n\n");
};

const NOWHERE_ELSE: OutsideGate = { allows: Effect.succeed(false), refusal: "" };

/**
 * `ReadContained` for a checkout: read by this server for one on this machine, by its machine's
 * host for one elsewhere; a machine that can't be reached, or whose host is too old to read
 * files, reads as unreadable.
 */
export const readContainedOn =
  (hosts: Pick<WorkerHostsShape, "get">) =>
  (checkout: Checkout): ReadContained =>
  (path, root) =>
    isLocalHost(checkout)
      ? readPreview(path, [root], NOWHERE_ELSE, (target, opened) =>
          readFilePreview(target, RULES_READ_BYTES, opened),
        )
      : hosts.get(hostOf(checkout)).pipe(
          Effect.mapError((error) => new InvalidState({ message: error.message })),
          Effect.flatMap((host) =>
            host.reads === undefined
              ? Effect.fail(new InvalidState({ message: "This machine's host can't read files." }))
              : host.reads.file(path, [root], { allowed: false, refusal: "" }, RULES_READ_BYTES),
          ),
        );

/**
 * The note on a thread's attached repos' rules, for its session: each extra checkout's, read where
 * it is, named as its project; none without extra checkouts, or when they can't be read in time.
 */
export const attachedRulesFor =
  (store: Pick<ThreadStoreShape, "listProjects">, hosts: Pick<WorkerHostsShape, "get">) =>
  (thread: Thread): Effect.Effect<string | undefined> =>
    Effect.gen(function* () {
      const extras = thread.extraCheckouts ?? [];
      if (extras.length === 0) return undefined;
      const projects = yield* store.listProjects.pipe(Effect.orElseSucceed(() => []));
      const read = yield* Effect.forEach(
        extras,
        (checkout) => {
          const root = checkout.repoRoot ?? checkout.path;
          const name =
            projects.find((project) => samePath(project.root, root))?.name ?? basename(root);
          return readRepoRules({ name, path: checkout.path }, readContainedOn(hosts)(checkout));
        },
        { concurrency: "unbounded" },
      ).pipe(Effect.timeoutOption(ATTACHED_RULES_WAIT_MS));
      return Option.match(read, {
        onNone: () => undefined,
        onSome: (rules) => attachedRulesNote(rules.filter((each) => each !== undefined)),
      });
    });
