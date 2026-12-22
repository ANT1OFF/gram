import type {
  HostedCompanionEvent,
  HostedCompanionProblem,
  HostedCompanionSay,
  HostedCompanionTarget,
  HostedCompanionWhere,
} from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { type HostedCompanionPort, hostedCompanionPortHere } from "./hosted-companion-port.ts";

export interface HostedCompanionsShape {
  readonly targets: () => Promise<ReadonlyArray<HostedCompanionTarget>>;
  /**
   * Tells `listener` how the companion there stands, then again each time it changed, until the
   * returned function is called. Everyone who watches one shares its reads.
   */
  readonly watch: (
    where: HostedCompanionWhere,
    listener: (event: HostedCompanionEvent) => void,
  ) => () => void;
  /** Sends a message; why it wasn't taken, or undefined. Whoever watches sees it soon after. */
  readonly send: (say: HostedCompanionSay) => Promise<HostedCompanionProblem | undefined>;
  readonly close: () => void;
}

/** How long until a companion is read again. */
export interface CompanionPace {
  /** While it works, and for `quickForMs` after a message to it. */
  readonly quickMs: number;
  readonly quickForMs: number;
  readonly restMs: number;
  /** While the sign-in has ended. The app answers that itself, and hears of a new one first. */
  readonly signInMs: number;
  /** The longest between tries while it can't be read. */
  readonly slowMs: number;
}

const PACE: CompanionPace = {
  quickMs: 2_000,
  quickForMs: 30_000,
  restMs: 10_000,
  signInMs: 3_000,
  slowMs: 60_000,
};

interface Watched {
  readonly where: HostedCompanionWhere;
  readonly listeners: Set<(event: HostedCompanionEvent) => void>;
  last: { readonly event: HostedCompanionEvent; readonly text: string } | undefined;
  timer: NodeJS.Timeout | undefined;
  reading: boolean;
  again: boolean;
  failures: number;
  quickUntil: number;
}

const keyOf = ({ origin, workspaceId }: HostedCompanionWhere) =>
  JSON.stringify([origin, workspaceId]);

const isWorking = (event: HostedCompanionEvent | undefined) =>
  event?.type === "seen" && (event.conversation.working || event.view.headline.pose === "working");

/** Follows hosted companions through the desktop app, reading each only while someone watches it. */
export const followCompanions = (
  port: HostedCompanionPort,
  pace: CompanionPace = PACE,
): HostedCompanionsShape => {
  const watched = new Map<string, Watched>();

  const tell = (each: Watched, event: HostedCompanionEvent) => {
    const text = JSON.stringify(event);
    if (each.last?.text === text) return;
    each.last = { event, text };
    for (const listener of each.listeners) listener(event);
  };

  const waitFor = (each: Watched, problem: HostedCompanionProblem | undefined): number => {
    if (problem?.kind === "signIn") return pace.signInMs;
    if (problem !== undefined)
      return Math.min(pace.slowMs, pace.restMs * 2 ** Math.max(0, each.failures - 1));
    return isWorking(each.last?.event) || Date.now() < each.quickUntil ? pace.quickMs : pace.restMs;
  };

  const read = async (each: Watched): Promise<void> => {
    clearTimeout(each.timer);
    if (each.reading) {
      each.again = true;
      return;
    }
    each.reading = true;
    const result = await port.ask({ op: "read", ...each.where });
    each.reading = false;
    if (each.listeners.size === 0) return;
    const problem: HostedCompanionProblem | undefined = result.ok
      ? "view" in result
        ? undefined
        : { kind: "refused", text: "The desktop app's answer isn't one the server reads." }
      : result.problem;
    each.failures = problem === undefined || problem.kind === "signIn" ? 0 : each.failures + 1;
    if (result.ok && "view" in result)
      tell(each, {
        type: "seen",
        account: result.account,
        view: result.view,
        conversation: result.conversation,
      });
    else if (
      problem !== undefined &&
      (problem.kind !== "offline" || each.failures > 1 || each.last === undefined)
    )
      tell(each, { type: "problem", problem });
    if (each.again) {
      each.again = false;
      void read(each);
      return;
    }
    each.timer = setTimeout(() => void read(each), waitFor(each, problem));
  };

  const start = (where: HostedCompanionWhere): Watched => {
    const each: Watched = {
      where: { origin: where.origin, workspaceId: where.workspaceId },
      listeners: new Set(),
      last: undefined,
      timer: undefined,
      reading: false,
      again: false,
      failures: 0,
      quickUntil: 0,
    };
    watched.set(keyOf(where), each);
    return each;
  };

  return {
    targets: async () => {
      const result = await port.ask({ op: "targets" });
      return result.ok && "targets" in result ? result.targets : [];
    },
    watch: (where, listener) => {
      const running = watched.get(keyOf(where));
      const each = running ?? start(where);
      const own = (event: HostedCompanionEvent) => listener(event);
      each.listeners.add(own);
      if (each.last !== undefined) own(each.last.event);
      if (running === undefined || each.last?.event.type === "problem") void read(each);
      return () => {
        each.listeners.delete(own);
        if (each.listeners.size > 0) return;
        clearTimeout(each.timer);
        if (watched.get(keyOf(where)) === each) watched.delete(keyOf(where));
      };
    },
    send: async (say) => {
      const result = await port.ask({ op: "send", ...say });
      const each = watched.get(keyOf(say));
      if (each !== undefined) {
        each.quickUntil = Date.now() + pace.quickForMs;
        void read(each);
      }
      return result.ok ? undefined : result.problem;
    },
    close: () => {
      for (const each of watched.values()) {
        each.listeners.clear();
        clearTimeout(each.timer);
      }
      watched.clear();
    },
  };
};

export class HostedCompanions extends Context.Service<HostedCompanions, HostedCompanionsShape>()(
  "@gram/server/HostedCompanions",
) {
  static readonly layer: Layer.Layer<HostedCompanions> = Layer.effect(
    HostedCompanions,
    Effect.acquireRelease(
      Effect.sync(() => followCompanions(hostedCompanionPortHere())),
      (followed) => Effect.sync(followed.close),
    ),
  );
}
