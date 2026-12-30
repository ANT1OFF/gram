// The companion a hosted server keeps for the person: main reads it and writes to it with that
// sign-in's `companion` token, takes only what it can read, and says when signing in again helps.

import type { HostedDiscovery, HostedWorkspace } from "@gram/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostedCompanions } from "./hosted-companion.ts";
import { type Failed, failed, type HostedScope, type TokenKeeper } from "./hosted.ts";
import { devicePrivateKeyFrom, generateDeviceKey } from "./keys.ts";
import { answerCompanion } from "./serve-companion.ts";

const ORIGIN = "https://hosted.example.test";
const KEY = "0b7a4a53-6f0e-4a57-9a52-6f1f3a4b5c6d";
const key = devicePrivateKeyFrom(generateDeviceKey().privateKeyPem);
const workspaces = [
  { id: "hw-1", name: "One", organisation: "Acme" },
] as unknown as ReadonlyArray<HostedWorkspace>;

const view = {
  workspaceId: "hw-1",
  name: "Juno",
  figure: "sprout",
  started: true,
  page: `${ORIGIN}/w/hw-1/companion`,
  headline: { pose: "needs", text: "One thing needs you" },
  needs: [{ id: "a1", kind: "ask", title: "Send the invoice?", status: "Approval" }],
  now: [],
  next: [],
  finished: [],
};
const conversation = {
  workspaceId: "hw-1",
  threadId: "t-1",
  state: "idle",
  messages: [
    {
      id: "m1",
      role: "user",
      at: "2026-12-21T09:00:00.000Z",
      text: "Morning",
      origin: { kind: "app", name: "Gram on desk" },
    },
    { id: "m2", role: "assistant", at: "2026-12-21T09:00:05.000Z", text: "Hi" },
  ],
};

const setup = (
  options: {
    readonly discovery?: Partial<HostedDiscovery>;
    readonly token?: Failed;
    readonly signedOut?: boolean;
    readonly answers?: Readonly<
      Record<string, { readonly status?: number; readonly body: unknown }>
    >;
    readonly machine?: string;
  } = {},
) => {
  const discovery = {
    name: "Example",
    companion_endpoint: `${ORIGIN}/companion`,
    companion_conversation_endpoint: `${ORIGIN}/companion/said`,
    companion_message_endpoint: `${ORIGIN}/companion/say`,
    ...options.discovery,
  } as unknown as HostedDiscovery;
  const scopes: HostedScope[] = [];
  const signedIn = { subject: "ada", keeper: undefined as unknown as TokenKeeper };
  const keeperHere = () =>
    ({
      subject: signedIn.subject,
      token: async (scope: HostedScope) => {
        scopes.push(scope);
        return (
          options.token ?? {
            ok: true as const,
            token: { accessToken: "at", tokenType: "DPoP" as const, expiresAt: 0, subject: "ada" },
          }
        );
      },
      nonce: {},
      signedOut: () => options.signedOut === true,
    }) as unknown as TokenKeeper;
  signedIn.keeper = keeperHere();
  const sent: Array<{ url: string; body: unknown }> = [];
  const answers: Readonly<Record<string, { readonly status?: number; readonly body: unknown }>> = {
    "/companion": { body: view },
    "/companion/said": { body: conversation },
    "/companion/say": { body: { sent: true } },
    ...options.answers,
  };
  const fetch = async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    const answer = answers[new URL(url).pathname];
    return new Response(JSON.stringify(answer?.body), { status: answer?.status ?? 200 });
  };
  const companions = hostedCompanions({
    servers: () => [{ origin: ORIGIN, discovery, ...signedIn, workspaces, problem: undefined }],
    callsOf: ({ keeper }) => ({ discovery, keeper, key, fetch }),
    machineFrom: () => options.machine ?? "desk",
  });
  const signInAgain = (subject = "ada") => {
    signedIn.subject = subject;
    signedIn.keeper = keeperHere();
  };
  return { companions, sent, scopes, signInAgain };
};

const accountOn = async (companions: ReturnType<typeof setup>["companions"]) => {
  const read = await companions.readCompanion(ORIGIN, "hw-1");
  return read.ok ? read.account : "";
};

const problemOf = async (options: Parameters<typeof setup>[0]) => {
  const read = await setup(options).companions.readCompanion(ORIGIN, "hw-1");
  return read.ok ? undefined : read.problem.kind;
};

const originsOn = async (machine: string) => {
  const read = await setup({ machine }).companions.readCompanion(ORIGIN, "hw-1");
  return read.ok ? read.conversation.messages.map((message) => message.origin) : undefined;
};

describe("a hosted companion, as main reaches it", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is read whole with the companion's own scope, for the workspace asked", async () => {
    const { companions, sent, scopes } = setup();
    expect(companions.companionTargets()).toEqual([
      {
        origin: ORIGIN,
        server: "Example",
        workspaceId: "hw-1",
        workspace: "One",
        organisation: "Acme",
      },
    ]);
    const read = await companions.readCompanion(ORIGIN, "hw-1");
    expect(read).toMatchObject({
      ok: true,
      view: { name: "Juno", needs: [{ title: "Send the invoice?" }] },
      conversation: {
        working: false,
        more: false,
        messages: [{ text: "Morning" }, { text: "Hi" }],
      },
    });
    expect(new Set(scopes)).toEqual(new Set(["companion"]));
    expect(sent.map((each) => each.body)).toEqual([
      { workspaceId: "hw-1" },
      { workspaceId: "hw-1", limit: 30 },
    ]);
  });

  it("says which messages a new chat took over", async () => {
    const body = { ...conversation, takenOver: [KEY] };
    const { companions } = setup({ answers: { "/companion/said": { body } } });
    expect(await companions.readCompanion(ORIGIN, "hw-1")).toMatchObject({
      ok: true,
      conversation: { takenOver: [KEY] },
    });
  });

  it("says where a message came from, unless that is here", async () => {
    expect(await originsOn("desk")).toEqual([undefined, undefined]);
    expect(await originsOn("laptop")).toEqual([{ kind: "app", name: "Gram on desk" }, undefined]);
  });

  it("is told what the person typed, from this computer by name, once per key", async () => {
    const { companions, sent } = setup({ machine: "a".repeat(200) });
    const account = await accountOn(companions);
    sent.length = 0;
    expect(
      await companions.tellCompanion(ORIGIN, "hw-1", { account, key: KEY, text: "Go" }),
    ).toEqual({ ok: true });
    expect(sent).toEqual([
      {
        url: `${ORIGIN}/companion/say`,
        body: { workspaceId: "hw-1", key: KEY, text: "Go", from: `Gram on ${"a".repeat(52)}` },
      },
    ]);
  });

  it("never sends what was written for one account as another, and knows the same one again", async () => {
    const { companions, sent, signInAgain } = setup();
    const account = await accountOn(companions);
    expect(account).not.toContain("ada");
    signInAgain();
    expect(await accountOn(companions)).toBe(account);
    signInAgain("bo");
    expect(await accountOn(companions)).not.toBe(account);
    sent.length = 0;
    const told = await companions.tellCompanion(ORIGIN, "hw-1", { account, key: KEY, text: "Go" });
    expect(told).toMatchObject({ ok: false, problem: { kind: "refused" } });
    expect(sent).toEqual([]);
  });

  it("opens decisions only on the server's own pages", async () => {
    for (const page of ["https://elsewhere.test/x", "javascript:alert(1)", "/w/hw-1"]) {
      const read = await setup({
        answers: { "/companion": { body: { ...view, page } } },
      }).companions.readCompanion(ORIGIN, "hw-1");
      expect(read.ok && read.view.page).toBe(ORIGIN);
    }
  });

  it("says when signing in again helps, when to wait, and when the server refused", async () => {
    expect(await setup({ signedOut: true }).companions.readCompanion(ORIGIN, "hw-1")).toEqual({
      ok: false,
      problem: { kind: "signIn", text: "You're signed out of Example." },
    });
    expect(await setup().companions.readCompanion("https://gone.test", "hw-1")).toEqual({
      ok: false,
      problem: { kind: "signIn", text: "You're signed out of gone.test." },
    });
    expect(await problemOf({ token: { ...failed("no"), uncovered: true } })).toBe("signIn");
    expect(await problemOf({ token: { ...failed("no"), signedOut: true } })).toBe("signIn");
    expect(await problemOf({ token: failed("no") })).toBe("offline");
    expect(await problemOf({ answers: { "/companion": { status: 502, body: {} } } })).toBe(
      "offline",
    );
    expect(await problemOf({ answers: { "/companion": { body: { name: 1 } } } })).toBe("refused");
    const { companions } = setup({
      answers: { "/companion/say": { status: 403, body: { error: { message: "Not here." } } } },
    });
    const account = await accountOn(companions);
    const said = { account, key: KEY, text: "Go" };
    const refused = await companions.tellCompanion(ORIGIN, "hw-1", said);
    expect(refused).toEqual({ ok: false, problem: { kind: "refused", text: "Not here." } });
  });

  it("asks a server that turned the sign-in down once a minute, and at once after a new one", async () => {
    vi.useFakeTimers();
    const { companions, scopes, signInAgain } = setup({
      token: { ...failed("no"), uncovered: true },
    });
    const read = async () => {
      const answer = await companions.readCompanion(ORIGIN, "hw-1");
      expect(answer).toMatchObject({ ok: false, problem: { kind: "signIn" } });
    };
    await read();
    const once = scopes.length;
    vi.advanceTimersByTime(59_000);
    await read();
    expect(scopes).toHaveLength(once);
    vi.advanceTimersByTime(1_000);
    await read();
    expect(scopes).toHaveLength(once * 2);
    signInAgain();
    await read();
    expect(scopes).toHaveLength(once * 3);
  });

  it("isn't offered by a server that names only some of its addresses, or for another workspace", async () => {
    const partial = setup({
      discovery: { companion_message_endpoint: undefined } as unknown as Partial<HostedDiscovery>,
    });
    expect(partial.companions.companionTargets()).toEqual([]);
    expect((await partial.companions.readCompanion(ORIGIN, "hw-1")).ok).toBe(false);
    const { companions, sent } = setup();
    expect((await companions.readCompanion(ORIGIN, "hw-9")).ok).toBe(false);
    expect((await companions.readCompanion("https://other.test", "hw-1")).ok).toBe(false);
    expect(sent).toEqual([]);
  });

  it("answers its server's requests, and refuses one the app doesn't send", async () => {
    const { companions, sent } = setup();
    const ask = async (message: Record<string, unknown>) =>
      (await answerCompanion({ type: "companion.request", id: "r1", ...message }, companions))
        ?.result;
    const where = { origin: ORIGIN, workspaceId: "hw-1" };
    expect(await ask({ op: "targets" })).toMatchObject({ ok: true, targets: [{ origin: ORIGIN }] });
    expect(await ask({ op: "read", ...where })).toMatchObject({ ok: true, view: { name: "Juno" } });
    const account = await accountOn(companions);
    expect(await ask({ op: "send", ...where, account, key: KEY, text: "Go" })).toEqual({
      ok: true,
      sent: true,
    });
    const before = sent.length;
    for (const bad of [
      { op: "send", ...where, key: KEY, text: "Go" },
      { op: "send", ...where, account, key: "k", text: "Go" },
      { op: "send", ...where, account, key: KEY, text: "" },
      { op: "send", ...where, account, key: KEY, text: "x".repeat(8001) },
      { op: "decide", ...where },
      { op: "read" },
    ])
      expect(await ask(bad)).toMatchObject({ ok: false });
    expect(sent).toHaveLength(before);
    expect(await answerCompanion({ type: "asks.request", id: "r1" }, companions)).toBeUndefined();
    expect(
      (await answerCompanion({ type: "companion.request", id: "r1", op: "targets" }, undefined))
        ?.result.ok,
    ).toBe(false);
  });
});
