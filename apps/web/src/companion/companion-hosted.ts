import {
  type HostedCompanionItem,
  type HostedCompanionMessage,
  type HostedCompanionProblem,
  type HostedCompanionTarget,
  type HostedCompanionView,
  type HostedCompanionWhere,
  ThreadId,
} from "@gram/contracts";

import type { NeedsYouItem } from "@/orchestration/needs-you-items";
import type { DotState } from "@/orchestration/status-dot";

import type { ActiveTool, AvatarMood, CompanionTask, SeenReply } from "./companion-model";
import type { CompanionSkin } from "./companion-skin";

/** The hosted companion the person picked, with the names it had then, so it still says which. */
export interface HostedPick extends HostedCompanionWhere {
  readonly server: string;
  readonly workspace: string;
}

/** What Gram last read of a hosted companion, and why it can't read it now. */
export interface HostedSeen {
  /** The account it was last read for, kept once signed out: what waits to be sent is that one's. */
  readonly account: string | undefined;
  readonly view: HostedCompanionView | undefined;
  readonly messages: readonly HostedCompanionMessage[];
  readonly working: boolean;
  readonly more: boolean;
  readonly problem: HostedCompanionProblem | undefined;
}

export const UNSEEN: HostedSeen = {
  account: undefined,
  view: undefined,
  messages: [],
  working: false,
  more: false,
  problem: undefined,
};

/** What the icon is given of a hosted companion, beside its needs, endings and state. */
export interface HostedSource {
  /** What its conversation goes by here (`hostedThread`). */
  readonly threadId: ThreadId;
  /** The look it wears there, when Gram draws it. */
  readonly skin: CompanionSkin | undefined;
  readonly loaded: boolean;
  readonly reply: SeenReply | undefined;
}

const CHOICE = "hosted:";

/** A hosted companion as a choice in the Workspace menus, beside workspaces and focuses. */
export const hostedChoice = ({ origin, workspaceId }: HostedCompanionWhere): string =>
  `${CHOICE}${origin}#${workspaceId}`;

export const isHostedChoice = (choice: string): boolean => choice.startsWith(CHOICE);

export const hostedOfChoice = (
  choice: string,
  targets: readonly HostedCompanionTarget[],
): HostedPick | undefined => {
  const found = targets.find((target) => hostedChoice(target) === choice);
  return found === undefined ? undefined : pickOf(found);
};

export const pickOf = ({
  origin,
  workspaceId,
  server,
  workspace,
}: HostedCompanionTarget): HostedPick => ({ origin, workspaceId, server, workspace });

/** What a menu calls it: its workspace, and the server that keeps it. */
export const hostedName = ({ workspace, server }: Pick<HostedPick, "workspace" | "server">) =>
  `${workspace} on ${server}`;

/** A stored pick, or nothing when it isn't one. */
export const readHosted = (value: unknown): HostedPick | undefined =>
  typeof value === "object" &&
  value !== null &&
  "origin" in value &&
  typeof value.origin === "string" &&
  "workspaceId" in value &&
  typeof value.workspaceId === "string" &&
  "server" in value &&
  typeof value.server === "string" &&
  "workspace" in value &&
  typeof value.workspace === "string"
    ? {
        origin: value.origin,
        workspaceId: value.workspaceId,
        server: value.server,
        workspace: value.workspace,
      }
    : undefined;

/** The id its conversation goes by where the companion follows threads; no thread of Gram's has it. */
export const hostedThread = (where: HostedCompanionWhere): ThreadId =>
  ThreadId.make(hostedChoice(where));

/** What it is called: its own name there, once read. */
export const nameOf = (seen: HostedSeen): string => seen.view?.name || "Companion";

const named = (pick: HostedPick) => ({ workspace: pick.workspace });

/** What waits on the person there, for the icon's count, its drops and their notifications. */
export const hostedNeeds = (seen: HostedSeen, pick: HostedPick): readonly NeedsYouItem[] =>
  (seen.view?.needs ?? []).map((item) => ({
    key: `${hostedChoice(pick)}:${item.id}`,
    ids: [item.id],
    kind: "wait",
    title: item.title,
    where: nameOf(seen),
    ...named(pick),
    threadId: undefined,
    owned: true,
  }));

const timeOf = (at: string | undefined): number => {
  const ms = at === undefined ? Number.NaN : Date.parse(at);
  return Number.isNaN(ms) ? 0 : ms;
};

/** The work it finished, so an ending is noticed once. `undefined` until it has been read. */
export const hostedEndings = (
  seen: HostedSeen,
  pick: HostedPick,
): readonly CompanionTask[] | undefined =>
  seen.view?.finished
    .filter((item) => item.kind === "task")
    .map((item) => ({
      id: ThreadId.make(`${hostedChoice(pick)}:${item.id}`),
      title: item.title,
      phase: "done" as const,
      ...(item.note === undefined ? {} : { line: item.note }),
      at: timeOf(item.at),
      ...named(pick),
    }));

export const hostedWorking = (seen: HostedSeen): boolean =>
  seen.working || seen.view?.headline.pose === "working";

export const hostedMood = (seen: HostedSeen): AvatarMood =>
  seen.view?.headline.pose === "error" ? "error" : hostedWorking(seen) ? "working" : "idle";

/** What the icon's hint says: why it can't be read, else what it is at. */
export const hostedTool = (seen: HostedSeen): ActiveTool | undefined => {
  if (seen.problem !== undefined) return { kind: "other", label: seen.problem.text, waiting: true };
  if (!hostedWorking(seen)) return undefined;
  const headline = seen.view?.headline;
  return {
    kind: "other",
    label: headline?.pose === "working" ? headline.text : `${nameOf(seen)} is working`,
  };
};

export type WorkGroupKey = "needs" | "now" | "next" | "finished";

export interface WorkRow {
  readonly item: HostedCompanionItem;
  /** It is part of the goal in the row above it. */
  readonly nested: boolean;
  /** The line under its title. */
  readonly line: string | undefined;
  readonly dot: DotState;
  /** Its edge: progress, else where it stands. */
  readonly edge: string | undefined;
}

export interface WorkGroup {
  readonly key: WorkGroupKey;
  readonly title: string;
  readonly rows: readonly WorkRow[];
}

const TITLES: Readonly<Record<WorkGroupKey, string>> = {
  needs: "Needs you",
  now: "Working now",
  next: "Coming up",
  finished: "Finished",
};
const DOTS: Readonly<Record<WorkGroupKey, DotState>> = {
  needs: "needs",
  now: "working",
  next: "held",
  finished: "done",
};

/** Its work in the order that matters to the person, each goal followed by its own tasks. */
export const workGroups = (view: HostedCompanionView): readonly WorkGroup[] =>
  (["needs", "now", "next", "finished"] as const).flatMap((key) => {
    const items = view[key];
    if (items.length === 0) return [];
    const goals = new Set(items.filter((each) => each.kind === "goal").map((each) => each.title));
    const under = (item: HostedCompanionItem) =>
      item.under !== undefined && goals.has(item.under) ? item.under : undefined;
    const ordered = items
      .filter((each) => under(each) === undefined)
      .flatMap((each) =>
        each.kind === "goal"
          ? [each, ...items.filter((task) => under(task) === each.title)]
          : [each],
      );
    return [
      {
        key,
        title: TITLES[key],
        rows: ordered.map((item): WorkRow => {
          const nested = under(item) !== undefined;
          const line = [nested ? undefined : item.under, item.note]
            .filter((part) => part !== undefined && part !== "")
            .join(" · ");
          return {
            item,
            nested,
            line: line === "" ? undefined : line,
            dot: DOTS[key],
            edge:
              item.progress === undefined
                ? item.status
                : `${item.progress.done} of ${item.progress.of}`,
          };
        }),
      },
    ];
  });

/** Where a message came from, when it wasn't written on the companion's own page. */
export const cameFrom = (message: HostedCompanionMessage): string | undefined => {
  const origin = message.origin;
  if (origin === undefined) return undefined;
  if (origin.kind === "app") return `From ${origin.name}`;
  return origin.by === "assistant" ? `From the assistant in ${origin.name}` : `From ${origin.name}`;
};

/** What the person said last and got no answer to, when its words alone say it whole. */
export const unansweredIn = (
  messages: readonly HostedCompanionMessage[],
): HostedCompanionMessage | undefined => {
  const last = messages.at(-1);
  return last?.role === "user" && last.automatic !== true && last.excerpt === undefined
    ? last
    : undefined;
};

/** A message on its way there: shown at once, and kept with why when it wasn't taken. */
export interface Sending {
  /** The account it was written for. */
  readonly account: string;
  readonly key: string;
  readonly text: string;
  /** The messages the conversation had when it was sent. */
  readonly before: readonly string[];
  readonly failed?: string | undefined;
}

const same = (a: string, b: string) => a.trim() === b.trim();

/** What is still on its way once `messages` have come: each new message of the person's settles one,
 * and so does a chat that took one over from the chat before. */
export const stillSending = (
  sending: readonly Sending[],
  messages: readonly HostedCompanionMessage[],
  takenOver: readonly string[] = [],
): readonly Sending[] => {
  const settled = new Set<string>();
  const left = sending.filter((each) => {
    if (takenOver.includes(each.key)) return false;
    const came = messages.find(
      (message) =>
        message.role === "user" &&
        !settled.has(message.id) &&
        !each.before.includes(message.id) &&
        same(message.text, each.text),
    );
    if (came === undefined) return true;
    settled.add(came.id);
    return false;
  });
  return left.length === sending.length ? sending : left;
};
