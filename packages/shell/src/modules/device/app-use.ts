import {
  DEVICE_APP_TASK_MOST_MS,
  DEVICE_COMMAND_APP_MOST_MS,
  DEVICE_GRANT_TTL_MS,
  type DeviceApproval,
  type DeviceAppAction,
  type DeviceAppRefused,
  type DeviceAppResult,
  type DeviceAppSeen,
  type DeviceRefusalReason,
  displayCommand,
  type SignedTurnGrant,
} from "@gram/contracts";
import type { AskRequest } from "./gate.ts";
import { approvalHash, waitCounted } from "./keys.ts";
import type { Admitted } from "./limits.ts";
import type { DeviceLogEntry } from "./log.ts";
import { askFields, type RequestBy } from "./request-by.ts";

/**
 * A thread's use of lent apps, behind the device's gate. The person is asked once, as it opens, and
 * the yes covers the apps the ask named, for that thread and the message they wrote. Opened for a
 * task, it lasts until the server says the task is done, which this device can't check, so it also
 * ends `DEVICE_APP_TASK_MOST_MS` after the message, and when the host says nothing has happened for
 * a while. Opened without one, it ends with the message's grant. Every later step passes the same
 * checks again, except the ask, the grant's time and how long since the person touched the machine.
 * The apps are driven by `AppHost`, which the embedding app brings: without one, none can be lent.
 */

/** A lent app as the gate holds it. */
export interface GateApp {
  readonly label: string;
  /** What the machine knows the app by, such as its bundle identifier. */
  readonly identity: string;
  /**
   * Whoever uses it can run any command, as in a terminal: the ask says so, and one yes lasts
   * `DEVICE_COMMAND_APP_MOST_MS` at most.
   */
  readonly commands?: boolean | undefined;
}

/** What a session is opened for. */
export interface AppUse {
  readonly origin: string;
  readonly workspace: string;
  readonly thread: { readonly id: string; readonly title: string };
  /** The apps the person said yes to, by id, the one that opens first at the front. */
  readonly apps: ReadonlyMap<string, GateApp>;
  /** The yes lasts as long as the thread's task, and `until` is only the latest it may end. */
  readonly task: boolean;
  /** When it must end, by the wall clock, and how far off that is now. */
  readonly until: number;
  readonly lastsMs: number;
}

export type AppStep = Exclude<DeviceAppAction, { readonly kind: "open" | "close" }>;
type AppRefusal = DeviceAppRefused;

export interface AppSession {
  /** Takes a step in one of its apps, and answers with that app's window after it. */
  readonly act: (
    appId: string,
    step: AppStep,
  ) => Promise<Omit<DeviceAppSeen, "until"> | AppRefusal>;
  /** Ends it. Called again, it does nothing. */
  readonly end: () => void;
  /** Aborts as it ends, with `"stopped"` for its reason when the person stopped it. */
  readonly over: AbortSignal;
}

export interface AppHost {
  /** The apps the person lends to this workspace now, by id. */
  readonly lent: (origin: string, workspace: string) => ReadonlyMap<string, GateApp>;
  /** Starts a session, which shows the person which apps are in use and how to stop it. */
  readonly open: (use: AppUse, withdrawn: AbortSignal) => Promise<AppSession | AppRefusal>;
}

/** Steps one yes covers, for each ten minutes it may last. */
export const APP_STEPS_MOST = 300;

export type AppPayload = RequestBy & {
  readonly grant: SignedTurnGrant;
  readonly appId: string;
  readonly action: DeviceAppAction;
  readonly reason?: string;
};

/** What a step did, for the person's record: never what was typed, only how much. */
export const appStepSaid = (action: DeviceAppAction): string => {
  switch (action.kind) {
    case "click":
      return `click ${"element" in action.at ? `element ${action.at.element}` : `${action.at.x}, ${action.at.y}`}`;
    case "type":
      return `type ${Array.from(action.text).length} characters`;
    case "key":
      return action.modifiers === undefined || action.modifiers.length === 0
        ? action.key.length === 1
          ? "press a character"
          : `press ${action.key}`
        : `press ${[...action.modifiers, action.key].join("+")}`;
    case "scroll":
      return `scroll ${action.direction}`;
    default:
      return action.kind;
  }
};

export interface AppUseDeps {
  readonly origin: string;
  readonly workspace: string;
  readonly host: Pick<AppHost, "open">;
  readonly apps: () => ReadonlyMap<string, GateApp>;
  readonly now: () => number;
  /** `saidYes`: the person said yes to this use already. */
  readonly whoAndWhen: (payload: RequestBy, saidYes: boolean) => AppRefusal | undefined;
  readonly admit: (payload: RequestBy) => Admitted | AppRefusal;
  readonly ask: (
    request: AskRequest,
    admitted: Admitted,
    signal: AbortSignal,
  ) => Promise<"allowed" | AppRefusal | "withdrawn">;
  readonly takenBack: (signal: AbortSignal) => AppRefusal | "withdrawn";
  /** A thread's use of apps ended. */
  readonly over: () => void;
  /** The person stopped it: nothing more of what they wrote to the thread is honoured. */
  readonly stopped: (thread: string) => void;
  readonly record: (payload: RequestBy, what: string, answer: DeviceLogEntry["answer"]) => void;
  readonly recordUnasked: (payload: RequestBy, what: string, answer: DeviceRefusalReason) => void;
}

interface Open {
  readonly thread: string;
  readonly nonce: string;
  readonly apps: ReadonlyMap<string, GateApp>;
  readonly session: AppSession;
  readonly until: number;
  readonly stepsMost: number;
  readonly timer: NodeJS.Timeout;
  steps: number;
}

const refusal = (why: DeviceRefusalReason): AppRefusal => ({ kind: "refused", why });

const nonceOf = (payload: AppPayload) => payload.grant.grant.nonce;
const saidOf = (names: string, action: DeviceAppAction) => `${names}: ${appStepSaid(action)}`;
const wantedBy = ({ action, appId }: AppPayload): ReadonlyArray<string> =>
  action.kind === "open" && action.task !== undefined
    ? [...new Set([appId, ...action.task.apps])]
    : [appId];

export const makeAppUse = (deps: AppUseDeps) => {
  let open: Open | undefined;
  let opening = false;
  let last: Promise<unknown> = Promise.resolve();
  const stoppedNonces = new Set<string>();
  const cantStartNonces = new Set<string>();

  const end = () => {
    const current = open;
    if (current === undefined) return;
    open = undefined;
    clearTimeout(current.timer);
    current.session.end();
    deps.over();
  };

  const mine = (payload: AppPayload): Open | undefined =>
    open !== undefined &&
    !open.session.over.aborted &&
    open.thread === payload.thread.id &&
    open.nonce === nonceOf(payload) &&
    deps.now() < open.until &&
    wantedBy(payload).every((id) => open?.apps.has(id))
      ? open
      : undefined;

  const step = async (current: Open, appId: string, taken: AppStep): Promise<DeviceAppResult> => {
    if (current.steps >= current.stepsMost) return refusal("too-many-requests");
    current.steps += 1;
    const seen = await current.session.act(appId, taken).catch(() => refusal("app-failed"));
    if (current.session.over.aborted && current.session.over.reason === "stopped")
      return refusal("app-stopped");
    return seen.kind === "refused" ? seen : { ...seen, until: current.until };
  };

  const early = (
    payload: AppPayload,
    saidYes: boolean,
  ): AppRefusal | ReadonlyMap<string, GateApp> => {
    if (stoppedNonces.has(nonceOf(payload))) return refusal("app-stopped");
    const why = deps.whoAndWhen(payload, saidYes);
    if (why !== undefined) return why;
    const lent = deps.apps();
    const wanted = new Map<string, GateApp>();
    for (const id of wantedBy(payload)) {
      const app = lent.get(id);
      if (app === undefined) return refusal("app-not-lent");
      wanted.set(id, app);
    }
    return wanted;
  };

  const namesOf = (payload: AppPayload) => {
    const lent = deps.apps();
    return wantedBy(payload)
      .map((id) => lent.get(id)?.label ?? "an app")
      .join(", ");
  };

  const openApp = async (payload: AppPayload, signal: AbortSignal): Promise<DeviceAppResult> => {
    const already = mine(payload);
    const apps = early(payload, already !== undefined);
    const said = saidOf(namesOf(payload), payload.action);
    const unasked = (why: DeviceRefusalReason) => {
      deps.recordUnasked(payload, said, why);
      return refusal(why);
    };
    if ("kind" in apps) return unasked(apps.why);
    if (already !== undefined) return step(already, payload.appId, { kind: "look" });
    if (cantStartNonces.has(nonceOf(payload)))
      return { ...unasked("app-unavailable"), cantStart: true };
    const task = payload.action.kind === "open" && payload.action.task !== undefined;
    const widens = task && open?.thread === payload.thread.id;
    if (opening || (open !== undefined && !open.session.over.aborted && !widens))
      return unasked("app-busy");
    const admitted = deps.admit(payload);
    if (!("settle" in admitted)) return unasked(admitted.why);
    opening = true;
    try {
      const { expiresAt, issuedAt } = payload.grant.grant;
      const each = [...apps.values()];
      const commands = each.filter((app) => app.commands === true).map(({ label }) => label);
      const mostMs = commands.length > 0 ? DEVICE_COMMAND_APP_MOST_MS : DEVICE_APP_TASK_MOST_MS;
      const byMessage = expiresAt + waitCounted(payload.waitedMs);
      const until = task ? Math.max(issuedAt + mostMs, byMessage) : byMessage;
      const identities = each.map(({ identity }) => identity);
      const approval: DeviceApproval = {
        origin: deps.origin,
        workspace: deps.workspace,
        requestId: payload.requestId,
        kind: "app",
        folder: "",
        target: identities.length === 1 ? (identities[0] ?? "") : JSON.stringify(identities),
        command: "",
        timeoutMs: Math.max(0, until - deps.now()),
      };
      const answer = await deps.ask(
        {
          approval,
          hash: approvalHash(approval),
          folderLabel: each.map(({ label }) => label).join(", "),
          display: displayCommand(
            each.map(({ identity, label }) => `${label} (${identity})`).join(", "),
          ),
          use: { apps: each.length, until, task, commands },
          ...askFields(payload),
        },
        admitted,
        signal,
      );
      const refusedNow = (opened: boolean): AppRefusal | "withdrawn" | undefined => {
        if (signal.aborted) return deps.takenBack(signal);
        const again = early(payload, opened && task);
        if ("kind" in again) return again;
        return [...apps].every(
          ([id, { identity, commands: runs }]) =>
            again.get(id)?.identity === identity && again.get(id)?.commands === runs,
        )
          ? undefined
          : refusal("app-not-lent");
      };
      const after = answer === "allowed" ? refusedNow(false) : answer;
      if (after !== undefined) {
        deps.record(payload, said, after === "withdrawn" ? "withdrawn" : after.why);
        return after === "withdrawn" ? refusal("not-answered") : after;
      }
      end();
      const lastsMs = Math.max(0, until - deps.now());
      const session = await deps.host
        .open(
          {
            origin: deps.origin,
            workspace: deps.workspace,
            thread: payload.thread,
            apps,
            task,
            until,
            lastsMs,
          },
          signal,
        )
        .catch(() => refusal("app-failed"));
      const stopped = () => {
        stoppedNonces.add(nonceOf(payload));
        deps.stopped(payload.thread.id);
      };
      if ("kind" in session) {
        if (session.why === "app-stopped") stopped();
        if (session.cantStart === true) cantStartNonces.add(nonceOf(payload));
        deps.record(payload, said, session.why);
        return session;
      }
      const gone = refusedNow(true);
      if (gone !== undefined) {
        session.end();
        deps.record(payload, said, gone === "withdrawn" ? "withdrawn" : gone.why);
        return gone === "withdrawn" ? refusal("not-answered") : gone;
      }
      const onOver = () => {
        if (session.over.reason === "stopped") stopped();
        if (open?.session === session) end();
      };
      open = {
        thread: payload.thread.id,
        nonce: nonceOf(payload),
        apps,
        session,
        until,
        stepsMost: APP_STEPS_MOST * Math.ceil(lastsMs / DEVICE_GRANT_TTL_MS),
        timer: setTimeout(end, Math.max(0, until - deps.now())),
        steps: 0,
      };
      const opened = open;
      if (session.over.aborted) onOver();
      else session.over.addEventListener("abort", onOver, { once: true });
      deps.record(payload, said, "allowed");
      const seen = await step(opened, payload.appId, { kind: "look" });
      if (signal.aborted && open === opened) end();
      return seen;
    } finally {
      opening = false;
    }
  };

  const act = async (payload: AppPayload, signal: AbortSignal): Promise<DeviceAppResult> => {
    const using = mine(payload);
    const apps = early(payload, using !== undefined);
    const { action } = payload;
    const said = saidOf(namesOf(payload), action);
    const current = "kind" in apps ? apps : (using ?? refusal("app-not-open"));
    if ("why" in current) {
      deps.recordUnasked(payload, said, current.why);
      return current;
    }
    if (signal.aborted) return refusal("not-answered");
    if (action.kind === "close") {
      end();
      deps.record(payload, said, "allowed");
      return { kind: "closed" };
    }
    if (action.kind === "open") return refusal("changed-request");
    const result = await step(current, payload.appId, action);
    if (action.kind !== "look")
      deps.record(payload, said, result.kind === "refused" ? result.why : "allowed");
    return result;
  };

  return {
    /**
     * Steps go one at a time, in the order they came: each acts on what the last one left. A close
     * waits for none of them, since the task they were for may be over.
     */
    use: (payload: AppPayload, signal: AbortSignal): Promise<DeviceAppResult> => {
      if (payload.action.kind === "open") return openApp(payload, signal);
      if (payload.action.kind === "close") return act(payload, signal);
      const next = last.then(() => act(payload, signal));
      last = next.catch(() => undefined);
      return next;
    },
    end,
    inUse: () => open !== undefined && !open.session.over.aborted,
  };
};
