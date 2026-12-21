import { WorkspaceId } from "@gram/contracts";
import { isSharedHeldName, isSharedPath, isSharedWorkspaceId } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import { type SharedNotice, storeNotice } from "./limit-notices.ts";
import type { SharedLog } from "./shared-log.ts";

const prefix = "pending-store server ";
const savedPaths = (value: string): string[] => {
  try {
    const paths: unknown = JSON.parse(value);
    return Array.isArray(paths)
      ? paths.filter(
          (path): path is string =>
            typeof path === "string" && isSharedPath(path) && !isSharedHeldName(path),
        )
      : [];
  } catch {
    return [];
  }
};

export const pendingStoreNotices = (
  told: Map<string, string>,
  save: Effect.Effect<void>,
  hub: PubSub.PubSub<SharedNotice>,
  log: SharedLog | undefined,
) => {
  const startup = [...told.keys()].filter((key) => key.startsWith(prefix));
  const revisions = new Map<string, number>();
  const receipts = new WeakMap<SharedNotice, number>();
  const remember = (workspaceId: WorkspaceId, paths: readonly string[]) =>
    Effect.suspend(() => {
      const key = prefix + workspaceId;
      const prior = told.get(key);
      const all = new Set(prior === undefined ? [] : savedPaths(prior));
      for (const path of paths) all.add(path);
      revisions.set(key, (revisions.get(key) ?? 0) + 1);
      told.set(key, JSON.stringify([...all]));
      return save;
    });
  const mark = (notice: SharedNotice) => {
    receipts.set(notice, revisions.get(prefix + notice.workspaceId) ?? 0);
    return notice;
  };
  const clear = (notice: SharedNotice) =>
    Effect.suspend(() => {
      const key = prefix + notice.workspaceId;
      if (receipts.get(notice) !== (revisions.get(key) ?? 0) || !told.delete(key))
        return Effect.void;
      return save;
    });
  const notices = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(hub);
      const replay: SharedNotice[] = [];
      for (const key of startup.splice(0)) {
        const id = key.slice(prefix.length);
        if (!isSharedWorkspaceId(id) || log === undefined) continue;
        const workspaceId = WorkspaceId.make(id);
        const paths = savedPaths(told.get(key) ?? "");
        const notice = mark(storeNotice(workspaceId, "failing", paths));
        if (
          paths.length > 0 &&
          (yield* log.alive(workspaceId).pipe(Effect.orElseSucceed(() => true)))
        )
          replay.push(notice);
        else yield* clear(notice);
      }
      return Stream.concat(Stream.fromIterable(replay), Stream.fromSubscription(subscription)).pipe(
        Stream.flatMap((notice) =>
          Stream.concat(
            Stream.make(notice),
            Stream.fromEffectDrain(clear(notice).pipe(Effect.uninterruptible)),
          ),
        ),
      );
    }),
  );
  return {
    remember,
    notices,
    publish: (notice: SharedNotice) => PubSub.publish(hub, mark(notice)),
  };
};
