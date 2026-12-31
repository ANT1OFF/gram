import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { ownersOf } from "../host/ownership.ts";
import { mayWriteIn } from "../host/workspace-owner.ts";
import type { RemoteHostsShape } from "../host/remote-hosts.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { ThreadWaitsShape } from "../waits/service.ts";
import type { AskAnswerDeps } from "./ask-answer.ts";

/**
 * What `asks/answer` needs to take a Done to an item of Waiting on you: the server's waits, and
 * the rule of who may write in a thread (`mayWriteIn`), as every other answer is held to. `undefined`
 * without waits, and then such an ask is refused.
 */
export const waitAnswers = (
  waits: ThreadWaitsShape | undefined,
  store: Pick<ThreadStoreShape, "getThread" | "getWait" | "getWorkspace"> | undefined,
  remoteHosts: Pick<RemoteHostsShape, "machines"> | undefined,
): AskAnswerDeps["waits"] =>
  waits === undefined || store === undefined
    ? undefined
    : {
        get: (threadId, id) =>
          store
            .getWait(threadId, id)
            .pipe(Effect.catchTag("NotFound", () => Effect.succeed(undefined))),
        resolve: waits.resolve,
        mayReach: (threadId: ThreadId) =>
          mayWriteIn(store, ownersOf(remoteHosts?.machines), threadId),
      };
