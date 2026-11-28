/**
 * Where this machine's asks may go: a workspace of a server signed in to that the person
 * authorized, in a decision the app drew, to take what waits on them in the local workspaces it
 * names (`local`, Gram's own workspace ids). `account` is the sign-in it was given under; another
 * sign-in is another target.
 */
export interface AsksTarget {
  readonly origin: string;
  /** What the server calls itself, as the app shows it. */
  readonly server: string;
  readonly workspaceId: string;
  readonly workspace: string;
  readonly account: string;
  readonly local: ReadonlyArray<string>;
}

/**
 * What the server asks the desktop app about its asks (`desktop-asks-port.ts`): where they may go
 * now, or to send one batch of ask events to one of those with the person's sign-in. The app
 * sends only to a target the person authorized, and only what `minimalAskBatch` keeps.
 */
export type AsksOp =
  | { readonly op: "targets" }
  | {
      readonly op: "send";
      readonly origin: string;
      readonly workspaceId: string;
      readonly account: string;
      readonly batch: unknown;
    };

export type AsksRequestMessage = { readonly type: "asks.request"; readonly id: string } & AsksOp;

export type AsksResult =
  | { readonly ok: true; readonly targets: ReadonlyArray<AsksTarget> }
  | { readonly ok: true; readonly ack: number }
  | { readonly ok: false; readonly why: string };

export interface AsksResponseMessage {
  readonly type: "asks.response";
  readonly id: string;
  readonly result: AsksResult;
}

const KIND_TITLES: Readonly<Record<string, string>> = {
  approval: "Approval waiting",
  question: "Question waiting",
  plan: "Plan waiting",
  review: "Review waiting",
};
const DESKTOP_TITLES: ReadonlySet<unknown> = new Set([
  "Approval waiting",
  "Question waiting",
  "Review waiting",
  "Plan waiting",
  "Action waiting",
]);

/**
 * An ask's title as a desktop sends it: one of five fixed labels for what kind it is ("Approval
 * waiting", "Question waiting", "Review waiting", "Plan waiting", "Action waiting"). Nothing anyone
 * wrote or named goes into it: not the ask's title, a tool's or server's name, a command, a path,
 * a tool's input, or the thread's title.
 */
export const desktopAskTitle = (data: Readonly<Record<string, unknown>>): string =>
  KIND_TITLES[String(data["kind"] === "wait" ? data["wait"] : data["kind"])] ?? "Action waiting";

/** Whether a title is exactly one of `desktopAskTitle`'s: the only titles main lets leave. */
export const isDesktopAskTitle = (title: unknown): boolean => DESKTOP_TITLES.has(title);

const OPAQUE_ID = /^d-[0-9a-f]{32}$/u;

const ASK_KINDS: ReadonlySet<unknown> = new Set(["approval", "question", "plan", "wait"]);
const WAIT_KINDS: ReadonlySet<unknown> = new Set(["decision", "review", "action", "draft"]);
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;
const KEY = /^[\x21-\x7e]{1,200}$/u;
const WORD = /^[a-z]{1,32}$/u;

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const idOf = (value: unknown) => (typeof value === "string" && ID.test(value) ? value : undefined);
const askIdOf = (value: unknown) =>
  typeof value === "string" && OPAQUE_ID.test(value) ? value : undefined;

const minimalEvent = (
  event: unknown,
  local: ReadonlySet<string>,
): Readonly<Record<string, unknown>> | undefined => {
  if (!isObject(event) || !isObject(event["data"])) return undefined;
  const { seq, at, type, data } = event;
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 1) return undefined;
  if (typeof at !== "number" || !Number.isFinite(at)) return undefined;
  const head = { seq, at, type };
  if (type === "sink.started") {
    const open = Array.isArray(data["openAsks"]) ? data["openAsks"] : [];
    if (open.length > 2000) return undefined;
    const openAsks = open.flatMap((each: unknown) => {
      const id = askIdOf(isObject(each) ? each["id"] : each);
      const shown = isObject(each) ? each["shown"] : undefined;
      if (id === undefined) return [];
      return [typeof shown === "string" && KEY.test(shown) ? { id, shown } : { id }];
    });
    return {
      ...head,
      data: { openAsks, ...(data["restarted"] === true ? { restarted: true } : {}) },
    };
  }
  const workspace = event["workspaceId"];
  if (typeof workspace !== "string" || !local.has(workspace)) return undefined;
  const id = askIdOf(data["id"]);
  if (id === undefined) return undefined;
  if (type === "ask.resolved") {
    const how = data["how"];
    const ending = data["ending"];
    if (typeof how !== "string" || !WORD.test(how)) return undefined;
    return {
      ...head,
      data: { id, how, ...(typeof ending === "string" && WORD.test(ending) ? { ending } : {}) },
    };
  }
  if (type !== "ask.opened" || !ASK_KINDS.has(data["kind"])) return undefined;
  const { kind, wait, shown, title } = data;
  if (!isDesktopAskTitle(title)) return undefined;
  return {
    ...head,
    data: {
      id,
      kind,
      ...(kind === "wait" ? { wait: WAIT_KINDS.has(wait) ? wait : "action" } : {}),
      ...(typeof shown === "string" && KEY.test(shown) ? { shown } : {}),
      title,
    },
  };
};

/** The most bytes a batch of asks a desktop sends holds, under what a receiver takes. */
export const ASK_BATCH_SENT_MOST_BYTES = 256 * 1024;

/**
 * A batch as a desktop sends it: `{v, source, events}` with every event rebuilt by `minimalEvent`
 * for the local workspaces the target takes, and no more than `ASK_BATCH_SENT_MOST_BYTES`.
 * `undefined` when anything in it can't be sent as it is, so the whole batch is refused rather
 * than sent with a gap in its numbers.
 */
export const minimalAskBatch = (
  batch: unknown,
  local: ReadonlyArray<string>,
):
  | { readonly v: number; readonly source: string; readonly events: ReadonlyArray<unknown> }
  | undefined => {
  if (!isObject(batch) || !Array.isArray(batch["events"])) return undefined;
  const { v, events } = batch;
  const source = idOf(batch["source"]);
  if (typeof v !== "number" || source === undefined || events.length === 0) return undefined;
  if (events.length > 200) return undefined;
  const only = new Set(local);
  const kept = events.map((event: unknown) => minimalEvent(event, only));
  if (kept.some((event) => event === undefined)) return undefined;
  const sent = { v, source, events: kept };
  return JSON.stringify(sent).length <= ASK_BATCH_SENT_MOST_BYTES ? sent : undefined;
};

/**
 * Whether an ask id is one a desktop sent (`d-` and a token): such an ask is shown elsewhere and
 * answered only in Gram on that computer, so an answer sent here for it is refused, saying so.
 */
export const isDesktopAskId = (id: string): boolean => OPAQUE_ID.test(id);

/** What an answer to a desktop's ask is told. */
export const DESKTOP_ASK_REFUSAL = "This item lives on a desktop. Answer it in Gram there.";
