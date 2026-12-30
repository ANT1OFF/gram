import type { DeviceFolder } from "@gram/contracts";
import type { TextOfOthers } from "./texts-of-others.ts";
import type { DeviceRefusal, DeviceTurn, NoDeviceTurn, NoDeviceTurnReason } from "./turns.ts";

/** Why a request wasn't made or didn't run, as the agent is told it. A fixed set, as the device's. */
export type DeviceToolRefusal =
  | DeviceRefusal
  | "no-device-turn"
  | "nothing-lent"
  | "unknown-folder"
  | "unknown-app"
  | "one-app"
  | "bad-step"
  | "timed-out"
  | "turn-changed"
  | "cut-off"
  | "too-long-now"
  | "renewed";

const SAID: Record<DeviceToolRefusal, string> = {
  "not-allowed-by-person": "The person refused this on their computer.",
  "not-answered": "Nobody answered the ask on the person's computer in time.",
  "no-grant": "The person's computer didn't take this turn's grant.",
  away: "The person's computer isn't connected now.",
  "outside-folders": "That path is outside the folder the person lent.",
  "credential-path": "That path is a credential location, which the computer never lends.",
  "not-a-file": "That path isn't a file (or a folder, for a listing).",
  "too-many-requests": "The person's computer is answering too many requests; wait for one to end.",
  paused: "The person paused lending on their computer.",
  "read-only": "The person lent this computer for reading only; it runs no commands.",
  "too-large": "The command is empty, too long or not plain text.",
  "not-for-this-person": "The person's computer refused a request on another person's behalf.",
  "changed-request": "A request with this id asked something else.",
  "app-not-lent": "The person doesn't lend that app.",
  "app-not-open": "That app isn't open for this thread now. Open it first, which asks the person.",
  "app-busy": "Another app or thread is being used on the person's computer now.",
  "app-stopped": "The person stopped this on their computer.",
  "app-unavailable":
    "The person's computer can't let an app be used now. They can see why there, in the app's menu.",
  "app-failed": "The app didn't answer. Open it again, which asks the person.",
  "app-cant-start":
    "The person's computer couldn't start using apps, and trying again won't help, for this app " +
    "or another. It told the person. Go on without it, or say what you needed it for.",
  "nobody-there":
    "The person hasn't said beforehand that this may run while they are away, so they must be " +
    "there to be asked. They can allow it in their desktop app's menu for lending this computer.",
  "no-device-turn": "No computer can be asked in this turn.",
  "nothing-lent":
    "The person wrote from their desktop app, but it lends this workspace nothing. They can lend " +
    "an app in their desktop app's menu for lending this computer, then write again.",
  "unknown-app": "The person lent no app by that name.",
  "one-app":
    "The person's desktop app is an older one that opens one app at a time. Name one, and close it " +
    "before you open another.",
  "bad-step":
    "That step is missing something: click needs `element` or `x` and `y`; type needs `text`; " +
    "key needs `key`; scroll needs `direction`.",
  "unknown-folder": "The person lent no folder by that name.",
  "timed-out": "The person's computer didn't finish in time; the request was withdrawn.",
  "turn-changed":
    "This turn can no longer ask the computer (it ended, its grant ran out, or other input " +
    "joined it); the request was withdrawn.",
  "cut-off":
    "The connection to the person's computer ended during this, and the computer stopped what ran " +
    "for it. Part of it may be done: look before you ask for it again.",
  "too-long-now":
    "Nothing was run. The connection to the person's computer is made anew every 15 minutes, which " +
    "stops what runs.",
  renewed:
    "Nothing was done. The connection to the person's computer was made anew just before this was " +
    "sent. Ask again.",
};

export const FINAL: ReadonlySet<DeviceToolRefusal> = new Set([
  "not-allowed-by-person",
  "credential-path",
  "outside-folders",
  "not-a-file",
  "read-only",
  "not-for-this-person",
  "app-not-lent",
  "app-stopped",
  "app-cant-start",
]);

export interface DeviceRefused {
  readonly refused: DeviceToolRefusal;
  readonly message: string;
  readonly folders?: ReadonlyArray<string>;
}

export const refused = (
  why: DeviceToolRefusal,
  folders?: ReadonlyArray<DeviceFolder>,
): DeviceRefused => ({
  refused: why,
  message: SAID[why] + (FINAL.has(why) ? " Don't ask for the same thing again in this turn." : ""),
  ...(folders === undefined ? {} : { folders: folders.map((folder) => folder.label) }),
});

/** Why a command isn't started: its connection holds one for `holdsMs`, and won't be renewed now. */
export const tooLongNow = (
  holdsMs: number,
  { leftMs, usedApps }: { readonly leftMs: number; readonly usedApps: boolean },
): DeviceRefused => {
  const plain = refused("too-long-now");
  const seconds = Math.floor(holdsMs / 1000);
  const now =
    seconds > 0
      ? `Now it holds a command for ${seconds} seconds: ask with \`timeoutSeconds\` of at most that, or later. `
      : "Now it holds none. ";
  const later = usedApps
    ? "An app was used on it, so it stays until it ends by itself, also once the app is closed: " +
      `that is in ${Math.max(1, Math.ceil(leftMs / 1000))} seconds. Ask again after that.`
    : "Another request is using it: once that is done, ask again and it is made anew.";
  return { ...plain, message: `${plain.message} ${now}${later}` };
};

const LATER =
  "The next turn can, once this one has ended, and at the latest when they write again.";
const AGAIN = "Ask them to write again from their desktop app once this turn has ended.";
const NOW = "they can do it now, while the turn runs.";
const LASTS =
  "What this thread itself sends a worker doesn't do this again when the worker reports back. What " +
  "came to the worker any other way does, in each of its reports, and so does everything in a worker " +
  "that this thread took on, or that is from before Gram told the two apart. A thread of its own, " +
  "with no part in this, isn't affected.";
const STAYS =
  "Text kept in a workspace, such as a routine, the footer of its briefs, the note on a worker " +
  "model, or a feature's plan and note, stays its writers' whatever anybody changes in it.";
const HOW_OUT: Record<TextOfOthers["kind"], string> = {
  text: "remove the text, save, and then write it anew in other words",
  stage: "clear the plan and note, give another stage, save, and then write them anew",
  name: "do without the name, with a new feature or group",
};
const TEXTS_NAMED = 5;

const aboutTexts = (texts: ReadonlyArray<TextOfOthers> = []) => {
  if (texts.length === 0) return `${STAYS} If that is the cause, the person can ${HOW_OUT.text}.`;
  const named = texts
    .slice(0, TEXTS_NAMED)
    .map(({ called, kind }) => `${called} (they can ${HOW_OUT[kind]})`);
  const more = texts.length - named.length;
  return `${STAYS} In this turn: ${named.join("; ")}${more > 0 ? `; and ${more} more` : ""}.`;
};

const inApp = (how: string | undefined, otherwise: string) =>
  how === undefined ? otherwise : `in the app under "${how}"`;

const LEND = "in their desktop app's menu for lending this computer";

const SAID_NO_TURN: Record<NoDeviceTurnReason, (none: Omit<NoDeviceTurn, "why">) => string> = {
  worker: () =>
    "No computer takes a request from this worker's thread now: the person's desktop app isn't " +
    "connected, is too old for that, or lends this workspace no folder. They can update it and " +
    "see how lending stands in its menu for lending this computer. Tell your orchestrator what " +
    "you need from it.",
  "not-their-thread": () =>
    "This thread was started by someone else than the person who wrote, so it can't ask their " +
    "computer. They can ask in a thread they started themselves.",
  "other-input": ({ texts, typedOnly }) =>
    typedOnly === true
      ? "Another person wrote or answered something in this turn, so it can't ask the person's " +
        `computer. ${LATER}`
      : "Another person's words, or something they did, came into this turn: a message, an answer, a " +
        "text they wrote part of, or a report from a worker they had a part in. So it can't ask the " +
        `person's computer. ${AGAIN} ${aboutTexts(texts)} ${LASTS}`,
  untold: ({ texts, typedOnly }) =>
    typedOnly === true
      ? "Nobody can tell who wrote a message in this turn, so it can't ask the person's computer. " +
        LATER
      : "Nobody can tell who wrote part of what came into this turn, so it can't ask the person's " +
        `computer. Writing again once this turn has ended helps until such text comes in again. ${aboutTexts(texts)} ` +
        LASTS,
  "nobody-wrote": () =>
    "The person hasn't written in this turn: something else began it, such as a wake or a " +
    `report. Ask them to write from their desktop app; ${NOW}`,
  "no-word": () =>
    "The person's latest message didn't come from their desktop app on the computer, but from a " +
    `browser or a phone. Ask them to write again from the desktop app; ${NOW}`,
  "not-traced": () =>
    "This server can't tell where a message in this turn was written: it started the thread, came " +
    "another way than through the desktop app's window, or waited while the server restarted. So " +
    `this turn can't ask the person's computer. ${AGAIN}`,
  edited: () =>
    "The person's message was changed while it waited in the queue, so it no longer lets this " +
    `turn ask their computer. Ask them to write again from their desktop app; ${NOW}`,
  "grant-over": () =>
    "It is more than ten minutes since this turn took the person's message, so it can't ask their " +
    "computer any more. Ask them to write again from their desktop app; " +
    NOW,
  "waited-too-long": () =>
    "The person wrote their message more than an hour before this turn took it, so it no longer " +
    "lets the turn ask their computer. Ask them to write again from their desktop app; " +
    NOW,
  "waited-old-app": () =>
    "The person's message waited in the queue, and its ten minutes ran out meanwhile: their " +
    "desktop app is too old to count them from when this turn began. Ask them to update it, or to " +
    `write again from it; ${NOW}`,
  declined: ({ how }) =>
    "The person was just offered to lend a folder of their computer to this workspace, and " +
    `didn't. Don't ask for it again in this turn. They can still do it ${inApp(how, LEND)}.`,
  "turn-over": () => `The turn that could ask the person's computer is over. ${AGAIN}`,
  "not-lent": ({ how }) =>
    "The person wrote from their desktop app, but it lends this workspace no folder. They can " +
    `lend one ${inApp(how, LEND)}, then write again.`,
  "not-connected": ({ how }) =>
    "The person's computer lends this workspace a folder but isn't connected for it now. Ask " +
    `them to write again in a moment. They can see how lending stands ${inApp(how, LEND)}.`,
  paused: ({ how }) =>
    "The person's computer has stopped taking requests until they say otherwise. They can let " +
    `threads ask again ${inApp(how, LEND)}, then write again.`,
  unknown: ({ how }) =>
    "The person's desktop app gave no permission with their message. Most often no folder is " +
    `lent to this workspace: they can lend one ${inApp(how, LEND)}, then write again. An older ` +
    "app doesn't say why; updating it may help.",
};

export const refusedWithReason = (none: NoDeviceTurn) => ({
  refused: "no-device-turn" as const,
  why: none.why,
  message: SAID_NO_TURN[none.why](none),
});

export const refusedIn = (turn: DeviceTurn, why: DeviceToolRefusal): DeviceRefused => {
  const plain = refused(why);
  return why === "nobody-there" && turn.noGrant !== undefined && turn.anyThread !== true
    ? { ...plain, message: `${plain.message} ${SAID_NO_TURN[turn.noGrant.why](turn.noGrant)}` }
    : plain;
};
