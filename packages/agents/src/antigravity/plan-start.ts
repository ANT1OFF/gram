import { readFileSync, statSync } from "node:fs";

import { messageOf } from "../acp/agent.ts";
import {
  AcpError,
  type AcpConnection,
  type AcpReply,
  AcpTransportError,
} from "../acp/connection.ts";
import { record } from "../acp/json.ts";
import { antigravityModels } from "./extensions.ts";

/** What the thread says while the person's Google plan is being made ready. */
export const PLAN_STARTING =
  "Your Google plan is starting. This takes about four minutes, then the thread goes on by itself.";

/** What a start or a turn fails with when the plan wasn't ready in time. */
export const PLAN_NOT_STARTED =
  "Your Google plan didn't start in time. Send your message again in a few minutes. If it fails again, connect your Google plan again.";

/** What a start or a turn fails with when the plan's login can't be used, which no wait changes. */
export const PLAN_REFUSED =
  "Your Google plan can't be used here now. Connect it again, let this machine stop, which it does after about ten minutes without work, then send your message again. If your organisation has turned Google plans off, connecting again won't help.";

/** What one fails with when the plan was connected again after the machine started. */
export const PLAN_OUTDATED =
  "Your Google plan was connected again after this machine started. Let the machine stop, which it does after about ten minutes without work, then send your message again.";

const LOOK_EVERY_MS = 1_000;
const CLOCK_SLACK_MS = 100;
const NOT_READY = /\b503\b|\bUNAVAILABLE\b|could not be made ready/;

const WAITS: ReadonlySet<string> = new Set([
  "session/new",
  "session/load",
  "session/resume",
  "session/prompt",
]);

const standing = (file: string): { readonly state: string; readonly at: number } | undefined => {
  try {
    return { state: readFileSync(file, "utf8"), at: statSync(file).mtimeMs };
  } catch {
    return undefined;
  }
};

const judged = (method: string, reply: AcpReply, file: string, askedAt: number): AcpReply => {
  if (
    reply.ok
      ? method === "session/prompt" || antigravityModels(record(reply.result)).length > 0
      : reply.error instanceof AcpTransportError
  )
    return reply;
  const plan = standing(file);
  if (plan === undefined || plan.at < askedAt - CLOCK_SLACK_MS) return reply;
  const failed = (message: string): AcpReply => ({
    ok: false,
    error: new AcpError(reply.ok ? -32603 : reply.error.code, message),
  });
  if (plan.state === "refused") return failed(PLAN_REFUSED);
  if (plan.state === "outdated") return failed(PLAN_OUTDATED);
  const gaveUp =
    plan.state === "late" ||
    (plan.state === "starting" && !reply.ok && NOT_READY.test(messageOf(reply.error)));
  return gaveUp ? failed(PLAN_NOT_STARTED) : reply;
};

/**
 * `connection` on a machine that makes a Google plan ready only when it is used, and says in `file`
 * how it stands: `starting`, `late` (it wasn't ready in time), `refused` or `outdated`. A request that waits
 * for it tells `waiting` so, once. One that fails because of it fails with what to do, rather than
 * with the CLI's own error, and so does a session that opened without it: the CLI opens one with no
 * models, in which every turn fails. Any other failure, the agent's own end above all, stays as it is.
 */
export const withPlanStart = (
  connection: AcpConnection,
  file: string | undefined,
  waiting: (message: string) => void,
): AcpConnection => {
  if (file === undefined || file === "") return connection;
  return {
    ...connection,
    request: async (method, params, onReply) => {
      if (!WAITS.has(method)) return connection.request(method, params, onReply);
      const askedAt = Date.now();
      const look = setInterval(() => {
        if (standing(file)?.state !== "starting") return;
        clearInterval(look);
        waiting(PLAN_STARTING);
      }, LOOK_EVERY_MS);
      const judge = (reply: AcpReply) => judged(method, reply, file, askedAt);
      try {
        const reply = await connection
          .request(method, params, onReply && ((each) => onReply(judge(each))))
          .then(
            (result) => judge({ ok: true, result }),
            (error: unknown) => {
              if (error instanceof AcpError) return judge({ ok: false, error });
              throw error;
            },
          );
        if (!reply.ok) throw reply.error;
        return reply.result;
      } finally {
        clearInterval(look);
      }
    },
  };
};
