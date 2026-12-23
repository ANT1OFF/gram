import { cloneFolderOf, parseRepoRemote, type Project, type RepoRemote } from "@gram/contracts";
import { Proc } from "@gram/git";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { createHash } from "node:crypto";
import { ServerConfig } from "../config.ts";
import { cloneRepo } from "../fs/clone.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { fileOrigin } from "../thread-profiles/repositories.ts";
import type { EmbedAnswer } from "./inbound.ts";

/** The most repositories one start names, as a profile's workplace takes them. */
export const THREAD_START_REPOSITORIES_MAX = 8;

/** What names a start to this server, so one sent again finds what it made. */
export const START_KEY = /^[A-Za-z0-9_-]{1,128}$/;

/** The id a start of this kind makes: the same for the same person and key, and no one else's. */
export const uuidOfStart = (kind: string, person: string, key: string): string => {
  const hex = createHash("sha256").update(`${kind}\0${person}\0${key}`).digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

const originUrl = (remote: RepoRemote): string =>
  remote.kind === "github" ? `https://github.com/${remote.owner}/${remote.repo}` : remote.url;

/** The repositories a start names, or why its body doesn't name them. */
export const remotesOf = (listed: unknown): Arr.NonEmptyReadonlyArray<RepoRemote> | string => {
  const remotes: Array<RepoRemote> = [];
  if (!Array.isArray(listed) || listed.length > THREAD_START_REPOSITORIES_MAX)
    return `\`repositories\` names 1 to ${THREAD_START_REPOSITORIES_MAX} repositories, the one it works in first`;
  for (const each of listed) {
    const parsed = typeof each === "string" ? parseRepoRemote(each.trim()) : undefined;
    if (parsed === undefined || "error" in parsed)
      return `${typeof each === "string" ? each : "A repository"} isn't owner/name or a git URL`;
    remotes.push(parsed);
  }
  return Arr.isReadonlyArrayNonEmpty(remotes)
    ? remotes
    : `\`repositories\` names 1 to ${THREAD_START_REPOSITORIES_MAX} repositories, the one it works in first`;
};

/**
 * What starts share: their repositories as projects, one named twice once, and one start at a time
 * per id, which a second call joins and which goes on when its caller leaves.
 */
export const makeStartParts = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const proc = yield* Proc;
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
  const scope = yield* Effect.scope;
  const starting = new Map<string, Deferred.Deferred<EmbedAnswer>>();

  const joinedOrOutlivingItsCaller = (id: string, start: Effect.Effect<EmbedAnswer>) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.suspend(() => {
        const running = starting.get(id);
        if (running !== undefined) return restore(Deferred.await(running));
        const made = Deferred.makeUnsafe<EmbedAnswer>();
        starting.set(id, made);
        return Effect.interruptible(start).pipe(
          Effect.onExit((exit) => {
            starting.delete(id);
            return Deferred.done(made, exit);
          }),
          Effect.forkIn(scope),
          Effect.andThen(restore(Deferred.await(made))),
        );
      }),
    );

  const projectOf = (remote: RepoRemote): Effect.Effect<Project, { readonly message: string }> =>
    config?.headless === true
      ? fileOrigin(proc, config.dataDir, originUrl(remote)).pipe(
          Effect.flatMap((filed) => store.ensureProject({ root: filed.path, name: filed.name })),
        )
      : store.getSettings.pipe(
          Effect.flatMap((settings) =>
            cloneRepo(store, { remote: originUrl(remote), cloneFolder: cloneFolderOf(settings) }),
          ),
          Effect.provideService(Proc, proc),
        );

  const projectsOf = (remotes: Arr.NonEmptyReadonlyArray<RepoRemote>) =>
    Effect.map(Effect.forEach(remotes, projectOf), (projects) =>
      Arr.dedupeWith(projects, (a, b) => a.root === b.root),
    );

  return { joinedOrOutlivingItsCaller, projectsOf };
});
