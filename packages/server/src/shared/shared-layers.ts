import * as Layer from "effect/Layer";
import type { startSteps } from "../logging/start-steps.ts";
import { SharedCopyLive } from "./shared-copy.ts";
import { SharedFolders } from "./shared-folders.ts";
import { SharedRestoreLive } from "./shared-restore.ts";

/** The shared folders, brought back from the deployment's copy where it has one, and copied to it. */
export const sharedFoldersLive = (step: (typeof startSteps)["step"]) =>
  step("sharedCopy", SharedCopyLive).pipe(
    Layer.provideMerge(SharedFolders.layer),
    Layer.provide(step("sharedRestore", SharedRestoreLive)),
  );
