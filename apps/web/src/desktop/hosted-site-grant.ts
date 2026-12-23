import type { DeviceNoGrant, SignedTurnGrant, ThreadId } from "@gram/contracts";
import type { HostedSiteBridge, HostedSiteTurnNote } from "@gram/contracts/desktop-bridge";

import type { Api } from "@/api/types";
import { sleep } from "@/lib/sleep";

/** How long a send waits for the desktop app's grant before it goes without one. */
export const HOSTED_SITE_GRANT_WAIT_MS = 2_000;

/** What the desktop app says for a message as it leaves: a grant, or why there is none. */
export interface HostedSiteWord {
  readonly deviceGrant?: SignedTurnGrant;
  readonly deviceNone?: DeviceNoGrant;
}

type Site = Pick<HostedSiteBridge, "turnGrant" | "turnNote" | "turnGrantLater">;
type OfferApi = Pick<Api, "deviceWanted" | "deviceAnswer">;

const following = new Map<ThreadId, AbortController>();

const REASONS: ReadonlySet<string> = new Set(["not-lent", "not-connected", "paused"]);

/** A newer app may give a reason this page doesn't know, which the server wouldn't take. */
const knownWhy = (why: "not-lent" | "not-connected" | "paused") =>
  REASONS.has(why) ? why : "unknown";

const noneOf = (note: HostedSiteTurnNote | null | undefined): DeviceNoGrant => {
  if (note === null || note === undefined || "grant" in note) return { why: "unknown" };
  return {
    why: note.why === "declined" ? "not-lent" : knownWhy(note.why),
    ...(note.how === undefined ? {} : { how: note.how.slice(0, 120) }),
  };
};

/**
 * Waits until the message's turn wants the person's computer, then asks the app, once, and passes
 * on what it answers. Any failure leaves the turn without the computer, as it was.
 */
const follow = async (
  threadId: ThreadId,
  offer: string,
  api: OfferApi,
  later: () => Promise<HostedSiteTurnNote | null>,
  signal: AbortSignal,
) => {
  try {
    const { wanted } = await api.deviceWanted(threadId, offer, signal);
    if (!wanted || signal.aborted) return;
    const note = await later().catch(() => null);
    await api.deviceAnswer(
      threadId,
      offer,
      note === null
        ? { why: "unknown" }
        : "grant" in note
          ? { deviceGrant: note.grant }
          : { why: note.why === "declined" ? note.why : knownWhy(note.why) },
    );
  } catch {
    return;
  }
};

/**
 * What the desktop app says for a message the person is sending to `threadId` now, when this page
 * is a hosted server's site open in the app's window for it: a grant when it lends this computer to
 * the workspace, and why there is none otherwise. The message is sent all the same, so any failure
 * here is no grant. Where the app can be asked again, this page waits for the message's turn to want
 * the computer; the next message to the thread takes its place.
 */
export const hostedSiteWord = async (
  threadId: ThreadId,
  api: OfferApi,
  site: Site | undefined = typeof window === "undefined" ? undefined : window.gramHostedSite,
): Promise<HostedSiteWord> => {
  if (site === undefined) return {};
  following.get(threadId)?.abort();
  following.delete(threadId);
  const { turnNote, turnGrantLater } = site;
  const asked: Promise<HostedSiteTurnNote | null> = (async () => {
    if (turnNote !== undefined) return turnNote(threadId);
    const grant = await site.turnGrant(threadId);
    return grant === null ? null : { grant };
  })().catch(() => null);
  const note = await Promise.race([asked, sleep(HOSTED_SITE_GRANT_WAIT_MS).then(() => undefined)]);
  if (note !== null && note !== undefined && "grant" in note) return { deviceGrant: note.grant };
  const none = noneOf(note);
  const late = note === undefined;
  if (turnGrantLater === undefined || !(late || note?.later === true)) return { deviceNone: none };
  const offer = crypto.randomUUID();
  const abort = new AbortController();
  following.set(threadId, abort);
  const later = async () => {
    const answered = late ? await asked : null;
    return answered !== null && "grant" in answered ? answered : turnGrantLater(threadId);
  };
  void follow(threadId, offer, api, later, abort.signal);
  return { deviceNone: { ...none, offer } };
};
