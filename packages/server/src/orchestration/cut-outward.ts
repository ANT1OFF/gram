import { effectiveCheckout, type GitState, type Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { clockText } from "../runtime/limit-wait.ts";
import type { OutwardStep, OutwardTurn } from "../runtime/outward-turns.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import { holdsNoGate } from "./gate-needs.ts";
import { cutThreadContinuation, restartContinuation } from "./rules.ts";

/** The checkout a push was made from, as the boot's refresh of it reads it now. */
export interface CutHead {
  readonly sha: string;
  /** A remote-tracking ref holds the head (`GitState.headOnRemote`); absent when not measured. */
  readonly onRemote?: boolean;
}

const DID_AND_RAN: Readonly<
  Record<Exclude<OutwardStep["doing"], "remote" | "gram">, readonly [did: string, ran: string]>
> = {
  push: ["pushed", "`git push`"],
  "pr.open": ["opened a pull request", "`gh pr create`"],
  "pr.merge": [
    "`gh pr merge` exited without error (it may only have queued the merge): check the PR before repeating it",
    "`gh pr merge`",
  ],
  "pr.close": ["closed a pull request", "`gh pr close`"],
  release: ["created a release", "`gh release create`"],
  "workflow.run": ["started a workflow run", "`gh workflow run`"],
  "repo.delete": ["deleted a repository", "`gh repo delete`"],
  unreadable: [
    "ran a command the outward gate couldn't read",
    "a command the outward gate couldn't read",
  ],
};

const GRAM_DID: Readonly<Record<string, string>> = {
  merge_when_ready: "armed `merge_when_ready`",
  set_auto_merge: "set auto-merge",
  pr_reply_to_thread: "replied on a review thread",
  pr_resolve_thread: "resolved a review thread",
  pr_request_rereview: "asked for a re-review",
  rerun_failed_jobs: "reran failed CI jobs",
  report_issue: "filed an issue",
  reply: "posted a reply in a conversation",
};

const wordsOf = (step: OutwardStep): readonly [did: string, ran: string] => {
  const on = step.pr === undefined ? "" : ` on ${step.pr}`;
  if (step.doing === "gram") {
    const tool = step.name ?? "a Gram tool";
    return [`${GRAM_DID[tool] ?? `called \`${tool}\``}${on}`, `\`${tool}\`${on}`];
  }
  if (step.doing === "remote") return [`ran \`${step.name}\``, `\`${step.name}\``];
  if (step.doing === "pr.merge" && step.autoMerge === true)
    return [
      "asked GitHub to merge a pull request when it is ready (`gh pr merge --auto`)",
      "`gh pr merge --auto`",
    ];
  const [did, ran] = DID_AND_RAN[step.doing];
  return step.doing === "push" && step.branch !== undefined
    ? [`${did} ${step.branch}`, `${ran} to ${step.branch}`]
    : [did, ran];
};

const stepText = (step: OutwardStep): string => {
  const [did, ran] = wordsOf(step);
  const look = `look at ${step.name === "reply" ? "the conversation" : "GitHub"} before repeating it`;
  switch (step.result) {
    case "done":
      return step.doing === "pr.merge" && step.autoMerge !== true ? did : `${did} (went through)`;
    case "failed":
      return `${ran} exited with an error: ${look}`;
    case "refused":
      return `${ran} was refused at its approval`;
    case "unclear":
      return `${ran} started at ${clockText(step.at)}; result unknown: ${look}`;
    case "open":
      return `${ran} started at ${clockText(step.at)} with no result: ${look}`;
  }
};

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** What Gram can't see, said after whatever it saw, so the worker still checks those. */
export const UNSEEN_OUTWARD =
  "Other outward actions may have run that Gram doesn't see (`gh api` and other `gh` commands, scripts, other connectors and tools): check anything you did by other means before repeating it.";

/**
 * What a restart continuation tells a worker its cut-off turn did outwardly, from the record of
 * that turn (`OutwardTurns`): each push, pull request, merge, comment or other outward step Gram
 * saw, with whether it went through, failed or has no result to say, or that it saw none; and
 * always that it can't see every outward action. `undefined` when the record doesn't cover the
 * turn: there is none, its harness can act without Gram seeing it (`holdsNoGate`), or Gram lost
 * sight of part of it. `head` is the checkout's head now, told after a push.
 */
export const cutOutwardText = (
  turn: OutwardTurn | undefined,
  head: CutHead | undefined,
): string | undefined => {
  if (turn === undefined || turn.blind === true || holdsNoGate(turn.agent)) return undefined;
  if (turn.steps.length === 0)
    return `Gram saw no push, pull request or reply in the cut-off turn. ${UNSEEN_OUTWARD}`;
  const steps = turn.steps.map(stepText);
  const more =
    turn.more === undefined || turn.more === 0
      ? []
      : [
          `${turn.more} more outward step${turn.more === 1 ? "" : "s"} that Gram kept no detail of: look at GitHub before repeating any`,
        ];
  const pushed = turn.steps.some((step) => step.doing === "push");
  const at =
    !pushed || head === undefined
      ? ""
      : ` Your checkout's HEAD is ${head.sha.slice(0, 7)}${head.onRemote === true ? ", which the remote has" : head.onRemote === false ? ", which the remote doesn't have yet" : ""}.`;
  return `In the cut-off turn, Gram saw: ${[...steps, ...more].map((text, i) => (i === 0 ? text : sentence(text))).join(". ")}.${at} ${UNSEEN_OUTWARD}`;
};

/**
 * `cutOutwardText` for `worker`'s turn among the boot's cut turns, with its checkout's head as
 * `stateFor` reads it after the boot's refresh when the record holds a push.
 */
export const toldOfCut = (
  runtimes: Pick<ThreadRuntimesShape, "cutOutward">,
  stateFor: (path: string) => Effect.Effect<GitState | undefined>,
  worker: Thread,
): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const turn = runtimes.cutOutward?.(worker.id);
    if (!(turn?.steps.some((step) => step.doing === "push") ?? false))
      return cutOutwardText(turn, undefined);
    const git = yield* stateFor(effectiveCheckout(worker).path);
    return cutOutwardText(
      turn,
      git === undefined || git.head === ""
        ? undefined
        : {
            sha: git.head,
            ...(git.headOnRemote === undefined ? {} : { onRemote: git.headOnRemote }),
          },
    );
  });

const RESTART_CONTINUE_KEY = "restart-continue";

const sendContinuation = (
  runtimes: Pick<ThreadRuntimesShape, "sendNotice">,
  threadId: Thread["id"],
  text: string,
): Effect.Effect<boolean> =>
  runtimes.sendNotice(threadId, RESTART_CONTINUE_KEY, { text, wordsFrom: [] }).pipe(
    Effect.as(true),
    Effect.catch((e) =>
      Effect.logWarning("couldn't continue a thread the restart cut off").pipe(
        Effect.annotateLogs({ threadId, error: e.message }),
        Effect.as(false),
      ),
    ),
  );

/**
 * Sends `worker`, cut off by the restart, its continuation (`restartContinuation`), telling it what
 * its cut-off turn did outwardly where the record covers it (`toldOfCut`) and the background work
 * the restart stopped (`lost`). Answers whether it went; a send that fails is logged.
 */
export const continueCutWorker = (
  runtimes: Pick<ThreadRuntimesShape, "cutOutward" | "sendNotice">,
  stateFor: (path: string) => Effect.Effect<GitState | undefined>,
  worker: Thread,
  lost: Parameters<typeof restartContinuation>[0],
): Effect.Effect<boolean> =>
  toldOfCut(runtimes, stateFor, worker).pipe(
    Effect.flatMap((told) =>
      sendContinuation(runtimes, worker.id, restartContinuation(lost, told)),
    ),
  );

/** As `continueCutWorker`, for a thread that is no workspace's worker (`cutThreadContinuation`). */
export const continueCutThread = (
  runtimes: Pick<ThreadRuntimesShape, "cutOutward" | "sendNotice">,
  stateFor: (path: string) => Effect.Effect<GitState | undefined>,
  thread: Thread,
): Effect.Effect<boolean> =>
  toldOfCut(runtimes, stateFor, thread).pipe(
    Effect.flatMap((told) => sendContinuation(runtimes, thread.id, cutThreadContinuation(told))),
  );
