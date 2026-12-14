// An agent's login leaves this computer only after the person chose Send in the app's own dialog,
// carries only the three fields the server keeps, goes only to the import address the server's
// discovery names with a proof of this machine's key for that request and that body, and the page
// learns only how it ended. Every login here is synthetic and every server a fake.

import { createHash, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import type { HostedSiteAgentLogin } from "@gram/contracts/desktop-bridge";
import { describe, expect, it } from "vitest";
import type { AgyLogin, AgyRead } from "./agent-login-read.ts";
import {
  AGENT_LOGIN_FOLLOW_MS,
  type AgentLoginFacts,
  type AgentLoginImport,
  importAgentLogin,
  type SiteFetch,
} from "./agent-login.ts";

const ORIGIN = "https://hosted.example";
const IMPORT = `${ORIGIN}/agent-logins/import`;
const ATTEMPT = `${ORIGIN}/agent-logins/imports/{attemptId}`;
const ATTEMPT_ID = "attempt-0123456789abcdef";
const REFRESH = `synthetic-refresh-${"r".repeat(24)}`;
const { privateKey: KEY } = generateKeyPairSync("ed25519");

const LOGIN: AgyLogin = {
  refreshToken: REFRESH,
  tokenType: "Bearer",
  authMethod: "consumer",
  email: "someone@example.com",
  expiry: 0,
};

interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly sentBytes?: Uint8Array;
}

type Answer = { status: number; body: unknown; nonce?: string };

const setUp = (
  answers: Array<Answer>,
  over: Partial<AgentLoginImport> & { read?: () => Promise<AgyRead> } = {},
) => {
  const seen: Array<Seen> = [];
  const asked: Array<AgentLoginFacts> = [];
  let reads = 0;
  let clock = 0;
  const order: Array<string> = [];
  const fetch: SiteFetch = async (url, init) => {
    seen.push({
      url,
      method: init.method,
      headers: init.headers,
      ...(init.body === undefined
        ? {}
        : { body: Buffer.from(init.body).toString("utf8"), sentBytes: init.body }),
    });
    const answer = answers.shift() ?? { status: 200, body: { state: "checking" } };
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: answer.nonce === undefined ? {} : { "dpop-nonce": answer.nonce },
    });
  };
  const nonce: { value?: string } = { value: "nonce-1" };
  const options: AgentLoginImport = {
    origin: ORIGIN,
    endpoints: { import: IMPORT, attempt: ATTEMPT },
    key: KEY,
    nonce,
    facts: { server: "Example", host: "hosted.example", organisation: "Acme" },
    account: async () => {
      order.push("account");
      return { sub: "person-ada", name: "Ada Lovelace", email: "ada@acme.example" };
    },
    read: async () => {
      order.push("read");
      reads += 1;
      return { found: LOGIN };
    },
    confirm: async (facts) => {
      asked.push(facts);
      return true;
    },
    fetch,
    current: () => true,
    there: () => true,
    focused: () => true,
    elapsed: () => clock,
    wait: async (ms) => {
      clock += ms;
    },
    attemptId: () => ATTEMPT_ID,
    ...over,
  };
  return {
    options,
    seen,
    asked,
    nonce,
    reads: () => reads,
    order,
    tick: (ms: number) => {
      clock += ms;
    },
  };
};

const claimsOf = (proof: string) => {
  const [header, claims, signature] = proof.split(".");
  const publicKey = createPublicKey(KEY);
  expect(
    verify(
      null,
      Buffer.from(`${header}.${claims}`),
      publicKey,
      Buffer.from(signature!, "base64url"),
    ),
  ).toBe(true);
  return JSON.parse(Buffer.from(claims!, "base64url").toString()) as Record<string, unknown>;
};

const neverHasLogin = (outcome: HostedSiteAgentLogin) =>
  expect(JSON.stringify(outcome)).not.toContain(REFRESH);

describe("sending an agent's login", () => {
  it("sends the three fields, with a proof for that body, and follows the attempt to its end", async () => {
    const { options, seen, asked, nonce } = setUp([
      { status: 202, body: { attemptId: ATTEMPT_ID, state: "checking" }, nonce: "nonce-2" },
      { status: 200, body: { state: "checking" } },
      { status: 200, body: { state: "done", outcome: "connected" } },
    ]);
    const outcome = await importAgentLogin(options);
    expect(outcome).toEqual({ outcome: "connected", email: "someone@example.com" });
    neverHasLogin(outcome);
    expect(asked).toEqual([
      {
        server: "Example",
        host: "hosted.example",
        organisation: "Acme",
        person: { sub: "person-ada", name: "Ada Lovelace", email: "ada@acme.example" },
        email: "someone@example.com",
      },
    ]);

    const [sent, ...followed] = seen;
    expect(sent?.url).toBe(IMPORT);
    expect(sent?.method).toBe("POST");
    expect(JSON.parse(sent?.body ?? "")).toEqual({
      attemptId: ATTEMPT_ID,
      auth: { token: { refresh_token: REFRESH, token_type: "Bearer" }, auth_method: "consumer" },
    });
    expect(sent?.headers).toMatchObject({
      origin: ORIGIN,
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    expect(Object.keys(sent?.headers ?? {})).not.toContain("authorization");
    const claims = claimsOf(sent?.headers["dpop"] ?? "");
    expect(claims).toMatchObject({ htm: "POST", htu: IMPORT, nonce: "nonce-1" });
    expect(claims["bdy"]).toBe(
      createHash("sha256")
        .update(sent?.body ?? "")
        .digest("base64url"),
    );
    expect(claims["ath"]).toBeUndefined();
    // The bytes it sent are zeroed once the request is made.
    expect(sent?.sentBytes?.every((byte) => byte === 0)).toBe(true);

    expect(followed.map((each) => [each.method, each.url, each.body])).toEqual([
      ["GET", `${ORIGIN}/agent-logins/imports/${ATTEMPT_ID}`, undefined],
      ["GET", `${ORIGIN}/agent-logins/imports/${ATTEMPT_ID}`, undefined],
    ]);
    const jtis = new Set<unknown>();
    for (const each of seen) jtis.add(claimsOf(each.headers["dpop"] ?? "")["jti"]);
    expect(jtis.size).toBe(3);
    const followClaims = claimsOf(followed[0]?.headers["dpop"] ?? "");
    expect(followClaims).toMatchObject({ htm: "GET", nonce: "nonce-2" });
    expect(followClaims["bdy"]).toBeUndefined();
    expect(nonce.value).toBe("nonce-2");
  });

  it("asks the server who the sign-in is for before anything here is read, and stops when it can't say", async () => {
    const named = setUp([{ status: 200, body: { state: "done", outcome: "connected" } }]);
    await importAgentLogin(named.options);
    expect(named.order).toEqual(["account", "read"]);
    const unnamed = setUp([], { account: async () => undefined });
    expect(await importAgentLogin(unnamed.options)).toEqual({ outcome: "unavailable" });
    expect(unnamed.reads()).toBe(0);
    expect(unnamed.asked).toEqual([]);
    expect(unnamed.seen).toEqual([]);
    const failing = setUp([], {
      account: async () => {
        throw new Error("offline");
      },
    });
    expect(await importAgentLogin(failing.options)).toEqual({ outcome: "unavailable" });
    expect(failing.reads()).toBe(0);
  });

  it("reads nothing once the window has lost the person's focus while the account was asked", async () => {
    const unfocused = setUp([], { focused: () => false });
    expect(await importAgentLogin(unfocused.options)).toEqual({ outcome: "refused" });
    expect([unfocused.reads(), unfocused.asked, unfocused.seen]).toEqual([0, [], []]);
  });

  it("answers refused, and sends nothing, when the dialog couldn't be shown to the person", async () => {
    const { options, seen } = setUp([], { confirm: async () => "refused" });
    expect(await importAgentLogin(options)).toEqual({ outcome: "refused" });
    expect(seen).toEqual([]);
    // A dialog that failed to open is not the person's Cancel.
    const broken = setUp([], {
      confirm: async () => {
        throw new Error("no dialog");
      },
    });
    expect(await importAgentLogin(broken.options)).toEqual({ outcome: "refused" });
    expect(broken.seen).toEqual([]);
  });

  it("gives the dialog the sign-in's and page's own check, to ask as it opens", async () => {
    let current = true;
    const stills: Array<boolean> = [];
    const { options } = setUp([], {
      current: () => current,
      confirm: async (_facts, still) => {
        stills.push(still());
        current = false;
        stills.push(still());
        return "refused";
      },
    });
    await importAgentLogin(options);
    expect(stills).toEqual([true, false]);
  });

  it("sends nothing when the person chooses Cancel", async () => {
    const { options, seen } = setUp([], { confirm: async () => false });
    expect(await importAgentLogin(options)).toEqual({ outcome: "declined" });
    expect(seen).toEqual([]);
  });

  it("sends nothing, and asks nothing, when there is no login it could send", async () => {
    for (const missing of ["not-found", "unreadable", "declined"] as const) {
      const { options, seen, asked } = setUp([], { read: async () => ({ missing }) });
      expect(await importAgentLogin(options)).toEqual({ outcome: missing });
      expect(seen).toEqual([]);
      expect(asked).toEqual([]);
    }
    const { email: _email, ...unnamed } = LOGIN;
    const nameless = setUp([], { read: async () => ({ found: unnamed }) });
    // The dialog must name the account, and the page is told it on success: no address, no send.
    expect(await importAgentLogin(nameless.options)).toEqual({ outcome: "unreadable" });
    expect(nameless.seen).toEqual([]);
    expect(nameless.asked).toEqual([]);
    // No address answers unreadable whatever the method, so the two never blur.
    const namelessWork = setUp([], {
      read: async () => ({ found: { ...unnamed, authMethod: "enterprise" } }),
    });
    expect(await importAgentLogin(namelessWork.options)).toEqual({ outcome: "unreadable" });
    expect(namelessWork.seen).toEqual([]);
    const { options, seen, asked } = setUp([], {
      read: async () => ({ found: { ...LOGIN, authMethod: "enterprise" } }),
    });
    expect(await importAgentLogin(options)).toEqual({ outcome: "workspace" });
    expect(seen).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("asks nothing once the page or the sign-in changed after the read, and sends nothing once they changed during the dialog", async () => {
    const before = setUp([], { current: () => false });
    expect(await importAgentLogin(before.options)).toEqual({ outcome: "refused" });
    expect(before.asked).toEqual([]);
    expect(before.seen).toEqual([]);
    let there = true;
    const during = setUp([], { current: () => there });
    const asking = during.options.confirm;
    during.options = {
      ...during.options,
      confirm: async (facts, still) => {
        there = false;
        return asking(facts, still);
      },
    };
    expect(await importAgentLogin(during.options)).toEqual({ outcome: "refused" });
    expect(during.asked).toHaveLength(1);
    expect(during.seen).toEqual([]);
  });

  it("stops reading an answer past its limit, and holds no more of it", async () => {
    let pulled = 0;
    let cancelled = false;
    const chunk = new Uint8Array(4096).fill(0x20);
    const huge = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        pulled += 1;
        if (pulled > 10_000) controller.close();
        else controller.enqueue(chunk);
      },
      cancel: () => {
        cancelled = true;
      },
    });
    const { options } = setUp([], { fetch: async () => new Response(huge, { status: 202 }) });
    expect(await importAgentLogin(options)).toEqual({ outcome: "unavailable" });
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(10);
  });

  it("sends the login once only when the sign-in or the page goes while the server asks for a nonce", async () => {
    let current = true;
    const challenged = setUp([], {
      current: () => current,
      fetch: async (url, init) => {
        challenged.seen.push({
          url,
          method: init.method,
          headers: init.headers,
          ...(init.body === undefined ? {} : { sentBytes: init.body }),
        });
        current = false;
        return new Response(JSON.stringify({ error: "use_dpop_nonce" }), {
          status: 401,
          headers: { "dpop-nonce": "nonce-2" },
        });
      },
    });
    expect(await importAgentLogin(challenged.options)).toEqual({ outcome: "unavailable" });
    expect(challenged.seen.map((each) => each.method)).toEqual(["POST"]);
    expect(challenged.seen[0]?.sentBytes?.every((byte) => byte === 0)).toBe(true);
  });

  it("asks again before a look's second round, and stops there once the page is gone", async () => {
    let there = true;
    const looked = setUp([], {
      there: () => there,
      fetch: async (url, init) => {
        looked.seen.push({ url, method: init.method, headers: init.headers });
        if (init.method === "POST")
          return new Response(JSON.stringify({ state: "checking" }), { status: 202 });
        there = false;
        return new Response(JSON.stringify({ error: "use_dpop_nonce" }), {
          status: 401,
          headers: { "dpop-nonce": "nonce-3" },
        });
      },
    });
    expect(await importAgentLogin(looked.options)).toEqual({ outcome: "unavailable" });
    expect(looked.seen.map((each) => each.method)).toEqual(["POST", "GET"]);
  });

  it("stops following an attempt as soon as the page that asked is gone", async () => {
    let there = true;
    const { options, seen, tick } = setUp(
      [
        { status: 202, body: { attemptId: ATTEMPT_ID, state: "checking" } },
        { status: 200, body: { state: "checking" } },
      ],
      {
        there: () => there,
        wait: async (ms) => {
          tick(ms);
          if (seen.length === 2) there = false;
        },
      },
    );
    expect(await importAgentLogin(options)).toEqual({ outcome: "unavailable" });
    expect(seen.map((each) => each.method)).toEqual(["POST", "GET"]);
  });

  it("follows an attempt on a clock with fractions to its end, past where a fractional timeout would throw", async () => {
    let clock = 0.25;
    const { options } = setUp([], {
      elapsed: () => clock,
      wait: async (ms) => {
        clock += ms + 0.3;
      },
      fetch: async () => {
        const body =
          clock >= 139_000 ? { state: "done", outcome: "connected" } : { state: "checking" };
        return new Response(JSON.stringify(body), { status: 202 });
      },
    });
    expect(await importAgentLogin(options)).toEqual({
      outcome: "connected",
      email: "someone@example.com",
    });
    expect(clock).toBeGreaterThan(139_000);
  });

  it("keeps to one deadline across waits and retries: no request starts past it", async () => {
    // Every answer asks for a new nonce, and each takes a tenth of the budget.
    const { options, seen, tick } = setUp([]);
    const slow: SiteFetch = async (url, init) => {
      await options.fetch(url, init);
      tick(AGENT_LOGIN_FOLLOW_MS / 10);
      return new Response(JSON.stringify({ state: "checking" }), { status: 202 });
    };
    expect(await importAgentLogin({ ...options, fetch: slow })).toEqual({
      outcome: "unavailable",
    });
    // The import and as many follows as fit, never one started past the deadline.
    expect(seen.length).toBeLessThanOrEqual(10);
    const late = setUp([]);
    const challenged: SiteFetch = async (url, init) => {
      await late.options.fetch(url, init);
      late.tick(AGENT_LOGIN_FOLLOW_MS);
      return new Response(JSON.stringify({ error: "use_dpop_nonce" }), {
        status: 401,
        headers: { "dpop-nonce": "nonce-late" },
      });
    };
    expect(await importAgentLogin({ ...late.options, fetch: challenged })).toEqual({
      outcome: "unavailable",
    });
    // A nonce challenge that comes at the deadline gets no second request.
    expect(late.seen).toHaveLength(1);
  });

  it("makes a new proof with the server's new nonce once, when it asks", async () => {
    const { options, seen } = setUp([
      { status: 401, body: { error: "use_dpop_nonce" }, nonce: "nonce-9" },
      { status: 200, body: { attemptId: ATTEMPT_ID, state: "done", outcome: "other-account" } },
    ]);
    expect(await importAgentLogin(options)).toEqual({ outcome: "other-account" });
    expect(seen).toHaveLength(2);
    expect(claimsOf(seen[1]?.headers["dpop"] ?? "")).toMatchObject({ nonce: "nonce-9" });
    expect(seen[1]?.body).toBe(seen[0]?.body);
  });

  it("tells the page why the server refused, never what it said", async () => {
    const cases: Array<[Answer, HostedSiteAgentLogin["outcome"]]> = [
      [{ status: 403, body: { error: "not_allowed", message: "x" } }, "not-allowed"],
      [{ status: 403, body: { error: "import_disabled" } }, "not-allowed"],
      [{ status: 422, body: { error: "not_personal" } }, "workspace"],
      [{ status: 422, body: { error: "not_a_login" } }, "didnt-work"],
      [{ status: 403, body: { error: "desktop_required" } }, "unavailable"],
      [{ status: 401, body: { error: "desktop_proof_refused" } }, "unavailable"],
      [{ status: 429, body: { error: "too_many" } }, "unavailable"],
      [{ status: 500, body: "down" }, "unavailable"],
    ];
    for (const [answer, expected] of cases) {
      const { options } = setUp([answer]);
      expect(await importAgentLogin(options), JSON.stringify(answer)).toEqual({
        outcome: expected,
      });
    }
  });

  it("passes on the outcome the attempt ended with, and only one it knows", async () => {
    for (const [ended, expected] of [
      ["didnt-work", "didnt-work"],
      ["unavailable", "unavailable"],
      ["workspace", "workspace"],
      ["something-new", "unavailable"],
    ] as const) {
      const { options } = setUp([
        { status: 202, body: { state: "checking" } },
        { status: 200, body: { state: "done", outcome: ended } },
      ]);
      expect(await importAgentLogin(options)).toEqual({ outcome: expected });
    }
    const { options } = setUp([
      { status: 202, body: { state: "checking" } },
      { status: 200, body: { state: "cancelled" } },
    ]);
    expect(await importAgentLogin(options)).toEqual({ outcome: "unavailable" });
  });

  it("gives up as unavailable when the attempt doesn't end in time, or isn't found", async () => {
    const { options, seen } = setUp([{ status: 202, body: { state: "checking" } }]);
    expect(await importAgentLogin(options)).toEqual({ outcome: "unavailable" });
    expect(seen.length).toBeLessThanOrEqual(AGENT_LOGIN_FOLLOW_MS / 2_000 + 1);
    const lost = setUp([
      { status: 202, body: { state: "checking" } },
      { status: 404, body: { error: "not_found" } },
    ]);
    expect(await importAgentLogin(lost.options)).toEqual({ outcome: "unavailable" });
  });

  it("is unavailable when the server can't be reached", async () => {
    const { options } = setUp([], {
      fetch: async () => {
        throw new Error("offline");
      },
    });
    expect(await importAgentLogin(options)).toEqual({ outcome: "unavailable" });
  });
});
