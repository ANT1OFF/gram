import type { ThreadId } from "@gram/contracts";
import { mayReachThread, ownersOf } from "../host/ownership.ts";
import type { RemoteHostsShape } from "../host/remote-hosts.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { ThreadWaitsShape } from "../waits/service.ts";
import type { AskAnswerDeps } from "./ask-answer.ts";

/**
 * What `asks/answer` needs to take a Done to an item of Waiting on you: the server's waits, and
 * the rule of who may reach a thread's machines, as every other answer is held to. `undefined`
 * without waits, and then such an ask is refused.
 */
export const waitAnswers = (
  waits: ThreadWaitsShape | undefined,
  store: Pick<ThreadStoreShape, "getThread"> | undefined,
  remoteHosts: Pick<RemoteHostsShape, "machines"> | undefined,
): AskAnswerDeps["waits"] =>
  waits === undefined || store === undefined
    ? undefined
    : {
        resolve: waits.resolve,
        mayReach: (threadId: ThreadId) =>
          mayReachThread(store.getThread, ownersOf(remoteHosts?.machines), threadId),
      };
