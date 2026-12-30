import type { ThreadSummary, ThreadWorktreeHook, WorkerJob } from "@gram/contracts";

/** Text up to this long stays in the list: a row shows a job's last line and a short command. */
export const LIST_TEXT_CHARS = 200;

const lightJob = (job: WorkerJob): WorkerJob => {
  const { command, ...rest } = job;
  const shortCommand = command === undefined || command.length <= LIST_TEXT_CHARS;
  if (shortCommand && job.tail.length <= LIST_TEXT_CHARS) return job;
  return {
    ...rest,
    ...(shortCommand && command !== undefined ? { command } : {}),
    tail:
      job.tail.length <= LIST_TEXT_CHARS
        ? job.tail
        : (job.tail.trimEnd().split("\n").at(-1) ?? "").slice(-LIST_TEXT_CHARS),
  };
};

const lightHook = (hook: ThreadWorktreeHook): ThreadWorktreeHook =>
  hook.result.status === "running" || hook.result.log.length <= LIST_TEXT_CHARS
    ? hook
    : { ...hook, result: { ...hook.result, log: "" } };

/** `summary` as the list of all threads carries it (`ThreadSummary.light`); itself when short. */
export const lightSummary = (summary: ThreadSummary): ThreadSummary => {
  const { jobs, worktreeHooks, profile } = summary.thread;
  const shortProfile =
    profile !== undefined && profile.charter.length > LIST_TEXT_CHARS
      ? { ...profile, charter: "" }
      : profile;
  const lightJobs = jobs?.map(lightJob);
  const lightHooks = worktreeHooks?.map(lightHook);
  if (
    shortProfile === profile &&
    (lightJobs ?? []).every((job, at) => job === jobs?.[at]) &&
    (lightHooks ?? []).every((hook, at) => hook === worktreeHooks?.[at])
  )
    return summary;
  return {
    ...summary,
    thread: {
      ...summary.thread,
      ...(shortProfile === undefined ? {} : { profile: shortProfile }),
      ...(lightJobs === undefined ? {} : { jobs: lightJobs }),
      ...(lightHooks === undefined ? {} : { worktreeHooks: lightHooks }),
    },
    light: true,
  };
};
