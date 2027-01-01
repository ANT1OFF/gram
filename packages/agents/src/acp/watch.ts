import { setTimeout as sleep } from "node:timers/promises";

/** What is wrong with what an agent runs on, right now. */
export interface Tampering {
  readonly problem: string;
  /** Gram's own rewrite of the files looks the same for a moment, so it only counts if it stays. */
  readonly mayPass: boolean;
}

const LOOK_EVERY_MS = 250;
const PASSES_WITHIN_MS = 3_000;

/** Holds an agent to the files it started on (`AcpAgentSpec.tampered`) while a session runs. */
export interface TamperWatch {
  /** Why the agent may no longer act, now or once a passing state has had its time. */
  readonly problem: () => Promise<string | undefined>;
  /** Answers one of the agent's requests with `answer`, or with `refused` where there is a problem. */
  readonly guard: (answer: () => Promise<unknown>, refused: unknown) => Promise<unknown>;
  /** Looks again unless it just did; called as the agent works. */
  readonly glance: () => void;
  /** Looks by itself until `rest`. */
  readonly watch: () => void;
  readonly rest: () => void;
}

/** Tells `onFound` once, the first time `given` finds something that stays. */
export const makeTamperWatch = (
  given: (() => Tampering | undefined) | undefined,
  onFound: (problem: string) => void,
): TamperWatch => {
  const look = given ?? (() => undefined);
  let found: string | undefined;
  let looked = 0;
  let settling: Promise<string | undefined> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const rest = () => {
    clearInterval(timer);
    timer = undefined;
  };
  const settle = async (seen: Tampering): Promise<string | undefined> => {
    const until = Date.now() + PASSES_WITHIN_MS;
    let now: Tampering | undefined = seen;
    while (now?.mayPass === true && Date.now() < until) {
      await sleep(LOOK_EVERY_MS / 5);
      now = look();
    }
    if (now === undefined || found !== undefined) return found;
    found = now.problem;
    rest();
    onFound(found);
    return found;
  };
  const problem = (): Promise<string | undefined> => {
    if (found !== undefined) return Promise.resolve(found);
    looked = Date.now();
    const seen = look();
    if (seen === undefined) return Promise.resolve(undefined);
    if (!seen.mayPass) return settle(seen);
    settling ??= settle(seen).finally(() => {
      settling = undefined;
    });
    return settling;
  };
  const glance = () => {
    if (Date.now() - looked >= LOOK_EVERY_MS) void problem();
  };
  return {
    problem,
    guard: (answer, refused) =>
      found === undefined && look() === undefined
        ? answer()
        : problem().then((why) => (why === undefined ? answer() : refused)),
    glance,
    watch: () => {
      if (given === undefined || timer !== undefined || found !== undefined) return;
      timer = setInterval(glance, LOOK_EVERY_MS);
      timer.unref();
    },
    rest,
  };
};
