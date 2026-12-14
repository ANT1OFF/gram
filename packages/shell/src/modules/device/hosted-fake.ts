import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { deviceRegistrationBytes } from "@gram/contracts";
import { dpopTarget, dpopThumbprint } from "./dpop.ts";
import { deviceIdOf, generateDeviceKey } from "./keys.ts";

/** Checks a DPoP proof as a server would, and answers with its claims, or undefined. */
export const checkProof = (proof: string | undefined, method: string, url: string) => {
  if (proof === undefined) return undefined;
  const [head, body, signature] = proof.split(".");
  if (head === undefined || body === undefined || signature === undefined) return undefined;
  const header = JSON.parse(Buffer.from(head, "base64url").toString()) as {
    typ: string;
    alg: string;
    jwk: { kty: string; crv: string; x: string };
  };
  const claims = JSON.parse(Buffer.from(body, "base64url").toString()) as Record<string, unknown>;
  if (header.typ !== "dpop+jwt" || header.alg !== "EdDSA") return undefined;
  const key = createPublicKey({ key: header.jwk, format: "jwk" });
  if (!verify(null, Buffer.from(`${head}.${body}`), key, Buffer.from(signature, "base64url")))
    return undefined;
  if (claims.htm !== method || claims.htu !== dpopTarget(url)) return undefined;
  return { claims, thumbprint: dpopThumbprint(key) };
};

const readBody = async (request: IncomingMessage): Promise<string> => {
  const parts: Array<Buffer> = [];
  for await (const part of request) parts.push(part as Buffer);
  return Buffer.concat(parts).toString();
};

const json = (status: number, value: unknown, headers: Record<string, string> = {}) => ({
  status,
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(value),
});

/** A small hosted server: discovery, sign-in, tokens bound to the device key, and devices. */
export const fakeServer = () => {
  const state = {
    codes: new Map<string, { challenge: string; redirect: string }>(),
    refresh: new Set<string>(),
    access: new Map<string, { scope: string; jkt: string }>(),
    challenges: new Set<string>(),
    nonce: "n-" + randomBytes(8).toString("hex"),
    askNonceOnce: true,
    issuer: "",
    sub: "person-ada",
    /** The organisation each grant is for, named in the token answer when set. */
    organization: undefined as string | undefined,
    expiresIn: 900,
    registeredKey: undefined as string | undefined,
    lieAboutId: false,
    forgotten: [] as Array<string>,
    refreshes: 0,
    tokenType: "DPoP",
    lendsDevices: true,
    giveRefresh: true,
    code: "",
    resourceNonce: undefined as string | undefined,
    workspacesStatus: 200,
    /** The workspaces listed, when not the one default. */
    workspaces: undefined as Array<Record<string, string>> | undefined,
    /** Ask for the token endpoint's own nonce on every call whose proof lacks it. */
    alwaysTokenNonce: false,
    tokenNonceErrors: 0,
    names: [] as Array<string>,
    /** Take threads moved from the device; the sign-in carries `workspaces:import`. */
    takesThreads: true,
    importScope: true,
    imported: [] as Array<unknown>,
    /** The scope the last sign-in asked for. */
    askedScope: "",
    /** How a thread import is answered, when not with the thread. */
    importAnswer: undefined as { status: number; body: unknown } | undefined,
    /** Give threads that moved there back; the sign-in carries `workspaces:export`. */
    givesThreads: true,
    /** What was asked for and settled, as the bodies came. */
    exported: [] as Array<unknown>,
    settled: [] as Array<unknown>,
    /** How an export or a settle is answered, when not with the bundle or a yes. */
    exportAnswer: undefined as { status: number; body: unknown } | undefined,
    settleAnswer: undefined as { status: number; body: unknown } | undefined,
    /** Run work sent from the device; the sign-in carries `threads:start`. */
    runsWork: true,
    /** Grants `machines:workers` (its discovery doesn't name the addresses; a test calls directly). */
    workerMachinesScope: false,
    /** Names worker-machine addresses in discovery, so the device offers them (never called here). */
    namesWorkerMachines: false,
    /** What was sent, waited on, said and stopped, as the bodies came. */
    started: [] as Array<Record<string, unknown>>,
    waited: [] as Array<Record<string, unknown>>,
    messaged: [] as Array<Record<string, unknown>>,
    stopped: [] as Array<Record<string, unknown>>,
    /** How a start is answered, when not with a new thread. */
    startAnswer: undefined as { status: number; body: unknown } | undefined,
    /** How a wait is answered, when not with a reply. */
    waitAnswer: undefined as { status: number; body: unknown } | undefined,
    /** Start the person's own machine from the device; named in discovery when on. */
    startsMachines: true,
    /** Names where its own site shows a workspace. */
    namesPages: true,
    /** Names where its own site shows a workspace in the main window's pane. */
    namesPanes: false,
    /** Names where the app asks for its site's one-time sign-in, and grants `site:session`. */
    siteSessions: false,
    /** How the end of the windows' sessions is answered, and how often it was asked. */
    siteEndStatus: 200,
    siteEnds: 0,
    /** Names where an agent's login on the device is sent (`agent_login_endpoints`). */
    namesAgentLogins: false,
    /** Names where the sign-in's own account is read (`account_endpoint`), and how it answers. */
    namesAccount: false,
    account: undefined as Record<string, unknown> | undefined,
    accountStatus: 200,
    accountHeaders: { "cache-control": "no-store" } as Record<string, string>,
    accountReads: 0,
    /** The `Cache-Control` each request for the account came with, a nonce's refused round included. */
    accountAsks: [] as Array<string | undefined>,
    /** Their machine's phase, and the phases a start goes through, one per read after it. */
    machine: "none",
    machineStarts: [] as Array<Record<string, unknown>>,
    machineAhead: [] as Array<string>,
  };
  const sent = new Map<string, string>();
  const ownThread = (asked: Record<string, unknown>) =>
    [...sent.values()].includes(String(asked["threadId"]));
  let origin = "";
  const handle = async (request: IncomingMessage) => {
    const url = new URL(request.url ?? "/", origin);
    const full = `${origin}${url.pathname}`;
    if (url.pathname === "/api/account") {
      const asked = request.headers["cache-control"];
      state.accountAsks.push(typeof asked === "string" ? asked : undefined);
    }
    if (url.pathname === "/.well-known/gram-hosted")
      return json(200, {
        version: 1,
        issuer: state.issuer || origin,
        name: "Example",
        client_id: "gram-desktop",
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        workspaces_endpoint: `${origin}/api/workspaces`,
        devices_endpoint: `${origin}/api/devices`,
        device_connect: `${origin.replace(/^http/, "ws")}/device/connect`,
        ...(state.namesPages ? { workspace_pages: `${origin}/w/` } : {}),
        ...(state.namesPanes ? { workspace_pane_pages: `${origin}/pane/w/` } : {}),
        ...(state.siteSessions ? { site_session_endpoint: `${origin}/api/site-session` } : {}),
        ...(state.namesAccount ? { account_endpoint: `${origin}/api/account` } : {}),
        ...(state.namesAgentLogins
          ? {
              agent_login_endpoints: {
                antigravity: {
                  import: `${origin}/agent-logins/import`,
                  attempt: `${origin}/agent-logins/imports/{attemptId}`,
                },
              },
            }
          : {}),
        ...(state.takesThreads ? { thread_import_endpoint: `${origin}/api/threads/import` } : {}),
        ...(state.givesThreads
          ? {
              thread_export_endpoint: `${origin}/api/threads/export`,
              thread_settle_endpoint: `${origin}/api/threads/settle`,
            }
          : {}),
        ...(state.runsWork
          ? {
              thread_start_endpoint: `${origin}/api/threads/start`,
              thread_wait_endpoint: `${origin}/api/threads/wait`,
              thread_message_endpoint: `${origin}/api/threads/message`,
              thread_stop_endpoint: `${origin}/api/threads/stop`,
              thread_check_endpoint: `${origin}/api/threads/check`,
              ...(state.startsMachines
                ? {
                    machine_status_endpoint: `${origin}/api/machine/status`,
                    machine_start_endpoint: `${origin}/api/machine/start`,
                  }
                : {}),
            }
          : {}),
        ...(state.namesWorkerMachines
          ? {
              worker_machines_endpoint: `${origin}/api/workers`,
              worker_machine_connect: `${origin.replace(/^http/, "ws")}/workers/relay`,
            }
          : {}),
      });
    if (url.pathname === "/oauth/authorize") {
      state.askedScope = url.searchParams.get("scope") ?? "";
      const code = state.code || randomBytes(12).toString("hex");
      const redirect = url.searchParams.get("redirect_uri") ?? "";
      state.codes.set(code, { challenge: url.searchParams.get("code_challenge") ?? "", redirect });
      const back = new URL(redirect);
      back.searchParams.set("code", code);
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      back.searchParams.set("iss", state.issuer || origin);
      return { status: 302, headers: { location: back.href }, body: "" };
    }
    if (url.pathname === "/oauth/token") {
      const proof = checkProof(request.headers.dpop as string | undefined, "POST", full);
      if (proof === undefined) return json(400, { error: "invalid_dpop_proof" });
      if ((state.askNonceOnce || state.alwaysTokenNonce) && proof.claims.nonce !== state.nonce) {
        state.askNonceOnce = false;
        state.tokenNonceErrors += 1;
        return json(400, { error: "use_dpop_nonce" }, { "dpop-nonce": state.nonce });
      }
      const form = new URLSearchParams(await readBody(request));
      let scope = `workspaces${state.lendsDevices ? " device:register device:connect" : ""}${state.importScope ? " workspaces:import" : ""}${state.givesThreads ? " workspaces:export" : ""}${state.runsWork ? " threads:start" : ""}${state.workerMachinesScope ? " machines:workers" : ""}${state.siteSessions ? " site:session" : ""}`;
      if (form.get("grant_type") === "authorization_code") {
        const code = state.codes.get(form.get("code") ?? "");
        state.codes.delete(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        if (
          code === undefined ||
          code.redirect !== form.get("redirect_uri") ||
          createHash("sha256").update(verifier).digest("base64url") !== code.challenge
        )
          return json(400, { error: "invalid_grant" });
      } else if (form.get("grant_type") === "refresh_token") {
        state.refreshes += 1;
        if (!state.refresh.delete(form.get("refresh_token") ?? ""))
          return json(400, { error: "invalid_grant" });
        const narrowed = form.get("scope");
        if (narrowed !== null && !scope.split(" ").includes(narrowed))
          return json(400, { error: "invalid_scope" });
        scope = narrowed ?? scope;
      } else return json(400, { error: "unsupported_grant_type" });
      const access = randomBytes(16).toString("hex");
      const refresh = randomBytes(16).toString("hex");
      state.access.set(access, { scope, jkt: proof.thumbprint });
      state.refresh.add(refresh);
      return json(200, {
        access_token: access,
        token_type: state.tokenType,
        expires_in: state.expiresIn,
        ...(state.giveRefresh ? { refresh_token: refresh } : {}),
        scope,
        sub: state.sub,
        ...(state.organization === undefined ? {} : { organization: state.organization }),
      });
    }
    const auth = (request.headers.authorization ?? "").replace(/^DPoP /, "");
    const held = state.access.get(auth);
    const proof = checkProof(
      request.headers.dpop as string | undefined,
      request.method ?? "",
      full,
    );
    if (
      held === undefined ||
      proof === undefined ||
      proof.thumbprint !== held.jkt ||
      proof.claims.ath !== createHash("sha256").update(auth).digest("base64url")
    )
      return json(401, { error: "invalid_token" });
    if (state.resourceNonce !== undefined && proof.claims.nonce !== state.resourceNonce)
      return json(
        401,
        { error: "use_dpop_nonce" },
        {
          "dpop-nonce": state.resourceNonce,
          "www-authenticate": 'DPoP error="use_dpop_nonce"',
        },
      );
    if (url.pathname === "/api/site-session/end" && held.scope === "site:session") {
      state.siteEnds += 1;
      return json(state.siteEndStatus, { ended: 1 });
    }
    if (url.pathname === "/api/account" && held.scope === "workspaces") {
      state.accountReads += 1;
      return json(
        state.accountStatus,
        state.account ?? { sub: state.sub, name: "Ada Lovelace", email: "ada@example.com" },
        state.accountHeaders,
      );
    }
    if (url.pathname === "/api/workspaces" && state.workspacesStatus !== 200)
      return json(state.workspacesStatus, { error: "down" });
    if (url.pathname === "/api/workspaces" && held.scope === "workspaces")
      return json(
        200,
        state.workspaces ?? [
          { id: "w1", name: "Platform", organisation: "Example", role: "member", devices: "on" },
        ],
      );
    if (url.pathname === "/api/devices/challenge" && held.scope === "device:register") {
      const challenge = randomBytes(24).toString("base64url");
      state.challenges.add(challenge);
      return json(200, { challenge });
    }
    if (url.pathname === "/api/devices" && held.scope === "device:register") {
      const asked = JSON.parse(await readBody(request)) as {
        publicKey: string;
        challenge: string;
        signature: string;
        name: string;
      };
      state.names.push(asked.name);
      if (!state.challenges.delete(asked.challenge)) return json(400, { error: "bad challenge" });
      const key = createPublicKey({
        key: { kty: "OKP", crv: "Ed25519", x: asked.publicKey },
        format: "jwk",
      });
      const signed = deviceRegistrationBytes({
        origin,
        subject: state.sub,
        publicKey: asked.publicKey,
        challenge: asked.challenge,
      });
      if (!verify(null, signed, key, Buffer.from(asked.signature, "base64url")))
        return json(400, { error: "bad signature" });
      state.registeredKey = asked.publicKey;
      const other = generateDeviceKey().publicKey;
      return json(201, { deviceId: deviceIdOf(state.lieAboutId ? other : asked.publicKey) });
    }
    if (url.pathname === "/api/threads/import" && held.scope === "workspaces:import") {
      state.imported.push(JSON.parse(await readBody(request)));
      return state.importAnswer === undefined
        ? json(200, { workspaceId: "w1", threadId: "t-moved", notes: ["Its edits are back."] })
        : json(state.importAnswer.status, state.importAnswer.body);
    }
    if (url.pathname === "/api/threads/export" && held.scope === "workspaces:export") {
      state.exported.push(JSON.parse(await readBody(request)));
      return state.exportAnswer === undefined
        ? json(200, { bundle: { format: 1, exportedAt: 1_000 } })
        : json(state.exportAnswer.status, state.exportAnswer.body);
    }
    if (url.pathname === "/api/threads/settle" && held.scope === "workspaces:export") {
      state.settled.push(JSON.parse(await readBody(request)));
      return state.settleAnswer === undefined
        ? json(200, { settled: true })
        : json(state.settleAnswer.status, state.settleAnswer.body);
    }
    if (url.pathname === "/api/threads/start" && held.scope === "threads:start") {
      const asked = JSON.parse(await readBody(request)) as Record<string, unknown>;
      state.started.push(asked);
      if (state.startAnswer !== undefined)
        return json(state.startAnswer.status, state.startAnswer.body);
      const key = String(asked["clientKey"]);
      const threadId = sent.get(key) ?? `t-sent-${sent.size + 1}`;
      sent.set(key, threadId);
      return json(200, {
        started: true,
        workspaceId: asked["workspaceId"],
        threadId,
        branch: `thread/${threadId}`,
      });
    }
    if (url.pathname === "/api/machine/start" && held.scope === "threads:start") {
      state.machineStarts.push(JSON.parse(await readBody(request)) as Record<string, unknown>);
      if (state.machine !== "running" && state.machineAhead.length === 0)
        state.machineAhead = ["starting", "running"];
      return json(200, { phase: state.machine, starting: state.machineAhead.length > 0 });
    }
    if (url.pathname === "/api/machine/status" && held.scope === "threads:start") {
      await readBody(request);
      state.machine = state.machineAhead.shift() ?? state.machine;
      return json(200, { phase: state.machine, starting: state.machineAhead.length > 0 });
    }
    if (url.pathname === "/api/threads/check" && held.scope === "threads:start") {
      const asked = JSON.parse(await readBody(request)) as { repositories: string[] };
      return json(200, {
        connected: true,
        items: asked.repositories.map((repository) =>
          repository.startsWith("example/")
            ? { repository, reach: "yes" }
            : { repository, reach: "no", reason: "The GitHub App doesn't reach it." },
        ),
        model: { agent: "claude", model: "example-model" },
      });
    }
    if (url.pathname === "/api/threads/wait" && held.scope === "threads:start") {
      const asked = JSON.parse(await readBody(request)) as Record<string, unknown>;
      state.waited.push(asked);
      if (!ownThread(asked)) return json(404, { error: { message: "No such thread." } });
      return state.waitAnswer === undefined
        ? json(200, {
            happened: true,
            reason: "reply",
            messages: [],
            latest: "m-2",
            reply: "Done: the tests pass.",
            thread: {
              id: asked["threadId"],
              title: "Fix the flaky test",
              state: "running",
              working: false,
              turns: 1,
            },
          })
        : json(state.waitAnswer.status, state.waitAnswer.body);
    }
    if (url.pathname === "/api/threads/message" && held.scope === "threads:start") {
      const asked = JSON.parse(await readBody(request)) as Record<string, unknown>;
      state.messaged.push(asked);
      if (!ownThread(asked)) return json(404, { error: { message: "No such thread." } });
      return json(200, { sent: true, queued: false, clientKey: asked["clientKey"], after: "m-2" });
    }
    if (url.pathname === "/api/threads/stop" && held.scope === "threads:start") {
      const asked = JSON.parse(await readBody(request)) as Record<string, unknown>;
      state.stopped.push(asked);
      if (!ownThread(asked)) return json(404, { error: { message: "No such thread." } });
      return json(200, { stopped: true });
    }
    if (url.pathname.startsWith("/api/devices/") && request.method === "DELETE") {
      state.forgotten.push(decodeURIComponent(url.pathname.slice("/api/devices/".length)));
      return { status: 204, headers: {}, body: "" };
    }
    return json(404, { error: "not found" });
  };
  const server: Server = createServer((request, response) => {
    void handle(request).then((answer) => {
      response.writeHead(answer.status, answer.headers);
      response.end(answer.body);
    });
  });
  return {
    state,
    server,
    /** Listens on loopback; with `named`, its addresses and proofs are on that origin instead. */
    start: (named?: string) =>
      new Promise<string>((done) => {
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          origin =
            named ??
            `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
          done(origin);
        });
      }),
    /** Where it listens, whatever origin it names. */
    local: () => {
      const address = server.address();
      return `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
    },
  };
};

/** The person's browser: follows the server's redirect back to the app. */
export const browser = async (url: string) => {
  const first = await fetch(url, { redirect: "manual" });
  const location = first.headers.get("location");
  if (location !== null) await (await fetch(location)).text();
};
