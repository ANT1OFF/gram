import type { HostedCompanionSay } from "@gram/contracts";
import { beforeEach, describe, expect, it } from "vitest";

import { hostedChoice } from "./companion-hosted";
import {
  draftHosted,
  dropHosted,
  retryHosted,
  takeHosted,
  tellHosted,
  useHosted,
} from "./companion-hosted-store";

const where = { origin: "https://hosted.example.com", workspaceId: "hw-1" };
const choice = hostedChoice(where);
const view = {
  name: "Juno",
  figure: "sprout",
  started: true,
  page: where.origin,
  headline: { pose: "idle" as const, text: "Ready" },
  needs: [],
  now: [],
  next: [],
  finished: [],
};
const seen = (texts: readonly string[]) => ({
  type: "seen" as const,
  view,
  conversation: {
    working: false,
    more: false,
    messages: texts.map((text, index) => ({
      id: `m${index}`,
      role: "user" as const,
      at: "2026-10-01T08:00:00.000Z",
      text,
    })),
  },
});
const sending = () => useHosted.getState().sending[choice] ?? [];

beforeEach(() => useHosted.setState({ seen: {}, sending: {}, drafts: {} }));

describe("a hosted companion in this window", () => {
  it("shows none of it once signed out", () => {
    takeHosted(choice, seen(["Hi"]));
    const signIn = { kind: "signIn" as const, text: "You're signed out of Example." };
    takeHosted(choice, { type: "problem", problem: signIn });
    expect(useHosted.getState().seen[choice]).toMatchObject({
      view: undefined,
      messages: [],
      problem: signIn,
    });
  });

  it("keeps what it last said while the server is away", () => {
    takeHosted(choice, seen(["Hi"]));
    const problem = { kind: "offline" as const, text: "Can't reach Example." };
    takeHosted(choice, { type: "problem", problem });
    expect(useHosted.getState().seen[choice]).toMatchObject({ view, problem });
    expect(useHosted.getState().seen[choice]?.messages).toHaveLength(1);
    takeHosted(choice, seen(["Hi"]));
    expect(useHosted.getState().seen[choice]?.problem).toBeUndefined();
  });

  it("shows a message at once, keeps it with why when it isn't taken, and sends it again as the same one", async () => {
    const told: HostedCompanionSay[] = [];
    let refuses = true;
    const api = {
      tellHostedCompanion: async (say: HostedCompanionSay) => {
        told.push(say);
        if (refuses) throw new Error("Example is away.");
      },
    };
    takeHosted(choice, seen(["Close it"]));
    const sent = tellHosted(api, where, "Close it");
    expect(sending()).toMatchObject([{ text: "Close it", failed: undefined }]);
    await sent;
    const [failed] = sending();
    expect(failed?.failed).toBe("Example is away.");

    refuses = false;
    await retryHosted(api, where, failed!);
    expect(told.map((say) => say.key)).toEqual([failed!.key, failed!.key]);
    expect(sending()).toMatchObject([{ failed: undefined }]);
    takeHosted(choice, seen(["Close it"]));
    expect(sending()).toHaveLength(1);
    takeHosted(choice, seen(["Close it", "Close it"]));
    expect(sending()).toEqual([]);
  });

  it("takes an unsent message out, and keeps a draft for each companion", () => {
    useHosted.setState({ sending: { [choice]: [{ key: "k", text: "Hi", before: [] }] } });
    dropHosted(choice, "k");
    draftHosted(choice, "Hi there");
    expect(sending()).toEqual([]);
    expect(useHosted.getState().drafts).toEqual({ [choice]: "Hi there" });
  });
});
