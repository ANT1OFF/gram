import type { AgentSession } from "@gram/agents";
import { isSharedHeldName, isSharedPath } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { standingFor } from "../shared/stand-in.ts";

/** The most `<shared>/…` paths one message has brought before it is delivered. */
export const NAMED_SHARED_MOST = 50;

const NAMED = /<shared>\/([^\s"'`<>()[\]{}]+)/g;

/**
 * The shared-folder paths `text` names as `<shared>/…`, as the folder has them: each once, in the
 * order named, at most `NAMED_SHARED_MOST`, without what the sync never carries.
 */
export const namedSharedPaths = (text: string): ReadonlyArray<string> => {
  const found = new Set<string>();
  for (const match of text.matchAll(NAMED)) {
    const path = match[1]!.replace(/[.,:;!?]+$/, "").replace(/\/+$/, "");
    if (isSharedPath(path) && !isSharedHeldName(path) && standingFor(path) === undefined)
      found.add(path);
    if (found.size >= NAMED_SHARED_MOST) break;
  }
  return [...found];
};

/**
 * `session`, its input delivered only once `bring` has had the shared-folder files the input names
 * brought to its machine: a brief or a handoff arrives with the files it points at. Everything
 * else is `session`'s own: a session is a plain object of fields and closures, with no `this` and no
 * getters, so a copy of it is the same session.
 */
export const withNamedSharedFiles = (
  session: AgentSession,
  bring: (text: string, steer: boolean) => Effect.Effect<void>,
): AgentSession => ({
  ...session,
  send: (...args) => bring(args[0].text, false).pipe(Effect.andThen(session.send(...args))),
  steer: (...args) => bring(args[0].text, true).pipe(Effect.andThen(session.steer(...args))),
});
