import {
  type DeviceApproval,
  type DeviceAppAction,
  type DeviceAppResult,
  type DeviceAppSeen,
  type DeviceRefusalReason,
  displayCommand,
} from "@gram/contracts";
import type { AskRequest } from "./gate.ts";
import { approvalHash } from "./keys.ts";
import type { Admitted } from "./limits.ts";
import type { DeviceLogEntry } from "./log.ts";
import { askFields, type RequestBy } from "./request-by.ts";

/**
 * A thread's use of one lent app, behind the device's gate. The person is asked once, as it opens,
 * and the yes covers that app, for that thread and the message they wrote, until the message's grant
 * ends. Every later step passes the same checks again, except the ask. The app itself is driven by
 * `AppHost`, which the embedding app brings: without one, no app can be lent.
 */

/** A lent app as the gate holds it. */
export interface GateApp {
  readonly label: string;
  /** What the machine knows the app by, such as its bundle identifier. */
  readonly identity: string;
}

/** What a session is opened for. */
export interface AppUse {
  readonly origin: string;
  readonly workspace: string;
  readonly thread: { readonly id: string; readonly title: string };
  readonly appId: string;
  readonly app: GateApp;
  /** When it must end, by the wall clock, and how far off that is now. */
  readonly until: number;
  readonly lastsMs: number;
}

export type AppStep = Exclude<DeviceAppAction, { readonly kind: "open" | "close" }>;
type AppRefusal = { readonly kind: "refused"; readonly why: DeviceRefusalReason };

export interface AppSession {
  /** Takes a step, and answers with the window after it. */
  readonly act: (step: AppStep) => Promise<Omit<DeviceAppSeen, "until"> | AppRefusal>;
  /** Ends it. Called again, it does nothing. */
  readonly end: () => void;
  /** Aborts as it ends, with `"stopped"` for its reason when the person stopped it. */
  readonly over: AbortSignal;
}

export interface AppHost {
  /** The apps the person lends to this workspace now, by id. */
  readonly lent: (origin: string, workspace: string) => ReadonlyMap<string, GateApp>;
  /** Starts a session, which shows the person that the app is in use and how to stop it. */
  readonly open: (use: AppUse, withdrawn: AbortSignal) => Promise<AppSession | AppRefusal>;
}

/** Steps one yes covers. */
export const APP_STEPS_MOST = 300;

export type AppPayload = RequestBy & {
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
  readonly whoAndWhen: (payload: RequestBy) => AppRefusal | undefined;
  readonly admit: (payload: RequestBy) => Admitted | AppRefusal;
  readonly ask: (
    request: AskRequest,
    admitted: Admitted,
    signal: AbortSignal,
  ) => Promise<"allowed" | AppRefusal | "withdrawn">;
  readonly takenBack: (signal: AbortSignal) => AppRefusal | "withdrawn";
  /** The person stopped it: nothing more of what they wrote to the thread is honoured. */
  readonly stopped: (thread: string) => void;
  readonly record: (payload: RequestBy, what: string, answer: DeviceLogEntry["answer"]) => void;
  readonly recordUnasked: (payload: RequestBy, what: string, answer: DeviceRefusalReason) => void;
}

interface Open {
  readonly thread: string;
  readonly nonce: string;
  readonly appId: string;
  readonly session: AppSession;
  readonly until: number;
  readonly timer: NodeJS.Timeout;
  steps: number;
}

const refusal = (why: DeviceRefusalReason): AppRefusal => ({ kind: "refused", why });

const nonceOf = (payload: AppPayload) => payload.grant.grant.nonce;
const saidOf = (app: GateApp | undefined, action: DeviceAppAction) =>
  `${app?.label ?? "an app"}: ${appStepSaid(action)}`;

export const makeAppUse = (deps: AppUseDeps) => {
  let open: Open | undefined;
  let opening = false;
  let last: Promise<unknown> = Promise.resolve();
  const stoppedNonces = new Set<string>();

  const end = () => {
    const current = open;
    if (current === undefined) return;
    open = undefined;
    clearTimeout(current.timer);
    current.session.end();
  };

  const mine = (payload: AppPayload): Open | undefined =>
    open !== undefined &&
    !open.session.over.aborted &&
    open.thread === payload.thread.id &&
    open.nonce === nonceOf(payload) &&
    open.appId === payload.appId
      ? open
      : undefined;

  const step = async (current: Open, taken: AppStep): Promise<DeviceAppResult> => {
    if (current.steps >= APP_STEPS_MOST) return refusal("too-many-requests");
    current.steps += 1;
    const seen = await current.session.act(taken).catch(() => refusal("app-failed"));
    if (current.session.over.aborted && current.session.over.reason === "stopped")
      return refusal("app-stopped");
    return seen.kind === "refused" ? seen : { ...seen, until: current.until };
  };

  const early = (payload: AppPayload): AppRefusal | GateApp => {
    if (stoppedNonces.has(nonceOf(payload))) return refusal("app-stopped");
    const why = deps.whoAndWhen(payload);
    if (why !== undefined) return why;
    return deps.apps().get(payload.appId) ?? refusal("app-not-lent");
  };

  const openApp = async (payload: AppPayload, signal: AbortSignal): Promise<DeviceAppResult> => {
    const app = early(payload);
    const said = saidOf(deps.apps().get(payload.appId), payload.action);
    const unasked = (why: DeviceRefusalReason) => {
      deps.recordUnasked(payload, said, why);
      return refusal(why);
    };
    if ("kind" in app) return unasked(app.why);
    const already = mine(payload);
    if (already !== undefined) return step(already, { kind: "look" });
    if (opening || (open !== undefined && !open.session.over.aborted)) return unasked("app-busy");
    const admitted = deps.admit(payload);
    if (!("settle" in admitted)) return unasked(admitted.why);
    opening = true;
    try {
      const { expiresAt } = payload.grant.grant;
      const approval: DeviceApproval = {
        origin: deps.origin,
        workspace: deps.workspace,
        requestId: payload.requestId,
        kind: "app",
        folder: "",
        target: app.identity,
        command: "",
        timeoutMs: Math.max(0, expiresAt - deps.now()),
      };
      const answer = await deps.ask(
        {
          approval,
          hash: approvalHash(approval),
          folderLabel: app.label,
          display: displayCommand(`${app.label} (${app.identity})`),
          ...askFields(payload),
        },
        admitted,
        signal,
      );
      const refusedNow = (): AppRefusal | "withdrawn" | undefined => {
        if (signal.aborted) return deps.takenBack(signal);
        const again = early(payload);
        if ("kind" in again) return again;
        return again.identity === app.identity ? undefined : refusal("app-not-lent");
      };
      const after = answer === "allowed" ? refusedNow() : answer;
      if (after !== undefined) {
        deps.record(payload, said, after === "withdrawn" ? "withdrawn" : after.why);
        return after === "withdrawn" ? refusal("not-answered") : after;
      }
      const lastsMs = Math.max(0, expiresAt - deps.now());
      const session = await deps.host
        .open(
          {
            origin: deps.origin,
            workspace: deps.workspace,
            thread: payload.thread,
            appId: payload.appId,
            app,
            until: expiresAt,
            lastsMs,
          },
          signal,
        )
        .catch(() => refusal("app-failed"));
      if ("kind" in session) {
        deps.record(payload, said, session.why);
        return session;
      }
      const gone = refusedNow();
      if (gone !== undefined) {
        session.end();
        deps.record(payload, said, gone === "withdrawn" ? "withdrawn" : gone.why);
        return gone === "withdrawn" ? refusal("not-answered") : gone;
      }
      const onOver = () => {
        if (session.over.reason === "stopped") {
          stoppedNonces.add(nonceOf(payload));
          deps.stopped(payload.thread.id);
        }
        if (open?.session === session) end();
      };
      open = {
        thread: payload.thread.id,
        nonce: nonceOf(payload),
        appId: payload.appId,
        session,
        until: expiresAt,
        timer: setTimeout(end, Math.max(0, expiresAt - deps.now())),
        steps: 0,
      };
      const opened = open;
      if (session.over.aborted) onOver();
      else session.over.addEventListener("abort", onOver, { once: true });
      deps.record(payload, said, "allowed");
      return await step(opened, { kind: "look" });
    } finally {
      opening = false;
    }
  };

  const act = async (payload: AppPayload, signal: AbortSignal): Promise<DeviceAppResult> => {
    const app = early(payload);
    const { action } = payload;
    const said = saidOf(deps.apps().get(payload.appId), action);
    const current = "kind" in app ? app : (mine(payload) ?? refusal("app-not-open"));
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
    const result = await step(current, action);
    if (action.kind !== "look")
      deps.record(payload, said, result.kind === "refused" ? result.why : "allowed");
    return result;
  };

  return {
    /** Steps go one at a time, in the order they came: each acts on what the last one left. */
    use: (payload: AppPayload, signal: AbortSignal): Promise<DeviceAppResult> => {
      if (payload.action.kind === "open") return openApp(payload, signal);
      const next = last.then(() => act(payload, signal));
      last = next.catch(() => undefined);
      return next;
    },
    end,
  };
};
