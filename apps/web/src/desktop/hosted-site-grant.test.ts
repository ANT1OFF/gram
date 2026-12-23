import type { DeviceOfferAnswer, SignedTurnGrant, ThreadId } from "@gram/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HOSTED_SITE_GRANT_WAIT_MS, hostedSiteWord } from "./hosted-site-grant";

// A message sent from a hosted server's site in the desktop app carries what the app says for it: a
// grant, or why there is none. When the app refuses or doesn't answer, the message still goes.

const T = "t1" as ThreadId;
const grant = { grant: { thread: "t1" }, signature: "s".repeat(86) } as unknown as SignedTurnGrant;

const offers = (wanted: boolean | Promise<boolean> = false) => {
  const answers: DeviceOfferAnswer[] = [];
  const waited: string[] = [];
  return {
    answers,
    waited,
    api: {
      deviceWanted: async (_thread: ThreadId, offer: string) => {
        waited.push(offer);
        return { wanted: await wanted };
      },
      deviceAnswer: async (_thread: ThreadId, _offer: string, answer: DeviceOfferAnswer) => {
        answers.push(answer);
        return { bound: true };
      },
    },
  };
};

afterEach(() => vi.useRealTimers());

const newer = async () => ({ why: "a-later-reason" }) as never;

describe("what the desktop app says for a hosted site's message", () => {
  it("is the grant it signed for that thread, from an older app too", async () => {
    const asked: string[] = [];
    const turnGrant = async (threadId: string) => {
      asked.push(threadId);
      return grant;
    };
    const { api } = offers();
    expect(await hostedSiteWord(T, api, { turnGrant })).toEqual({ deviceGrant: grant });
    expect(asked).toEqual(["t1"]);
    const turnNote = async () => ({ grant });
    expect(await hostedSiteWord(T, api, { turnGrant, turnNote })).toEqual({ deviceGrant: grant });
    expect(asked).toEqual(["t1"]);
  });

  it("is nothing outside the app's window, and unknown from an app that doesn't say", async () => {
    const { api, waited } = offers();
    expect(await hostedSiteWord(T, api, undefined)).toEqual({});
    const unknown = { deviceNone: { why: "unknown" } };
    expect(await hostedSiteWord(T, api, { turnGrant: async () => null })).toEqual(unknown);
    expect(
      await hostedSiteWord(T, api, { turnGrant: () => Promise.reject(new Error("gone")) }),
    ).toEqual(unknown);
    expect(await hostedSiteWord(T, api, { turnGrant: async () => null, turnNote: newer })).toEqual(
      unknown,
    );
    vi.useFakeTimers();
    const waiting = hostedSiteWord(T, api, { turnGrant: () => new Promise(() => undefined) });
    await vi.advanceTimersByTimeAsync(HOSTED_SITE_GRANT_WAIT_MS);
    expect(await waiting).toEqual(unknown);
    expect(waited).toEqual([]);
  });

  it("asks the app again only once the turn wants the computer", async () => {
    const wants = Promise.withResolvers<boolean>();
    const { api, answers, waited } = offers(wants.promise);
    const turnGrantLater = vi.fn(async () => ({ grant }));
    const word = await hostedSiteWord(T, api, {
      turnGrant: async () => null,
      turnNote: async () => ({ why: "not-lent", how: "Menu > Lend", later: true }),
      turnGrantLater,
    });
    expect(word).toEqual({
      deviceNone: { why: "not-lent", how: "Menu > Lend", offer: waited[0] },
    });
    expect(turnGrantLater).not.toHaveBeenCalled();
    wants.resolve(true);
    await vi.waitFor(() => expect(answers).toEqual([{ deviceGrant: grant }]));
    expect(turnGrantLater).toHaveBeenCalledExactlyOnceWith("t1");
  });

  it("passes on a no, and asks nothing when the turn never wanted it", async () => {
    const site = {
      turnGrant: async () => null,
      turnNote: async () => ({ why: "not-lent" as const, later: true }),
      turnGrantLater: vi.fn(async () => ({ why: "declined" as const })),
    };
    const never = offers(false);
    await hostedSiteWord(T, never.api, site);
    const wants = offers(true);
    await hostedSiteWord(T, wants.api, site);
    await vi.waitFor(() => expect(wants.answers).toEqual([{ why: "declined" }]));
    expect(site.turnGrantLater).toHaveBeenCalledOnce();
    expect(never.answers).toEqual([]);
  });

  it("gives a grant that came too late for the message once the turn wants it", async () => {
    vi.useFakeTimers();
    const { api, answers } = offers(true);
    const turnGrantLater = vi.fn(async () => null);
    const given = Promise.withResolvers<{ grant: SignedTurnGrant }>();
    const word = hostedSiteWord(T, api, {
      turnGrant: async () => null,
      turnNote: () => given.promise,
      turnGrantLater,
    });
    await vi.advanceTimersByTimeAsync(HOSTED_SITE_GRANT_WAIT_MS);
    expect((await word).deviceNone).toMatchObject({ why: "unknown", offer: expect.any(String) });
    given.resolve({ grant });
    await vi.advanceTimersByTimeAsync(0);
    expect(answers).toEqual([{ deviceGrant: grant }]);
    expect(turnGrantLater).not.toHaveBeenCalled();
  });

  it("lets a newer message to the thread take its place", async () => {
    const wants = Promise.withResolvers<boolean>();
    const first = offers(wants.promise);
    const turnGrantLater = vi.fn(async () => ({ grant }));
    const site = {
      turnGrant: async () => null,
      turnNote: async () => ({ why: "not-lent" as const, later: true }),
      turnGrantLater,
    };
    await hostedSiteWord(T, first.api, site);
    const second = offers(true);
    wants.resolve(true);
    await hostedSiteWord(T, second.api, site);
    await vi.waitFor(() => expect(second.answers).toHaveLength(1));
    expect(turnGrantLater).toHaveBeenCalledOnce();
    expect(first.answers).toEqual([]);
  });
});
