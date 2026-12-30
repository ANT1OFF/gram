import { execFileSync } from "node:child_process";
import { createServer, request } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createSocketServer, type Server as SocketServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAN_WAIT_HEADER } from "@gram/contracts/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  ghConfig,
  ghThreadEnv,
  NO_THREAD,
  onlyReads,
  relayRequest,
  type RouteCall,
  sendWaiting,
  callerOfAuthorization,
} from "./github-relay.ts";

const AS_THREAD = { authorization: "token gram-thread:thr_1" };

interface Sent {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

const servers: SocketServer[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** The relay over a real HTTP listener, with the route stood in by `answer`. */
const relayed = async (
  endpoint: { url: string; token?: string; tokenFile?: string },
  call: {
    method?: string;
    path: string;
    host: string;
    headers?: Record<string, string>;
    body?: string;
  },
  answer: (sent: Sent) => Response = () => Response.json({ ok: true }),
) => {
  const sent: Sent[] = [];
  const fake = async (url: string, init: RouteCall) => {
    const record: Sent = {
      url,
      method: init.method,
      headers: init.headers,
      body: init.body === undefined ? "" : Buffer.from(init.body).toString("utf8"),
    };
    sent.push(record);
    return answer(record);
  };
  const server = createServer((req, res) => void relayRequest(endpoint, fake)(req, res));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const reply = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method: call.method ?? "GET",
        path: call.path,
        headers: { host: call.host, ...call.headers },
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end(call.body);
  });
  return { sent, reply };
};

/** What `gh` gets for a read sent on with the relay's own sender. */
const relayedFor = async (url: string) => {
  const server = createServer((req, res) => void relayRequest({ url })(req, res));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const reply = await new Promise<number | undefined>((resolve, reject) => {
    const headers = { host: "api.github.com", ...AS_THREAD };
    request({ host: "127.0.0.1", port, path: "/repos/acme/widgets", headers }, (res) => {
      res.resume();
      resolve(res.statusCode);
    })
      .on("error", reject)
      .end();
  });
  return { reply };
};

const listening = async (server: SocketServer) => {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as { port: number }).port;
};
const query = (text: string) => Buffer.from(JSON.stringify({ query: text }));

const marked = async (call: { method?: string; path: string; body?: string }, as = AS_THREAD) => {
  const { sent } = await relayed(
    { url: "https://route.example.invalid" },
    { ...call, host: "api.github.com", headers: { ...as, [CAN_WAIT_HEADER]: "1" } },
  );
  return sent[0]!.headers[CAN_WAIT_HEADER];
};

const codeAfter = async (error: Error) => {
  const { reply } = await relayed(
    { url: "https://route.example.invalid" },
    {
      method: "POST",
      path: "/graphql",
      host: "api.github.com",
      headers: AS_THREAD,
      body: "{}",
    },
    () => {
      throw error;
    },
  );
  expect(reply.status).toBe(502);
  return (JSON.parse(reply.body) as { code?: string }).code;
};
const because = (code: string) =>
  new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });

describe("the GitHub relay", () => {
  it("sends a read to the route's api part with the route's token, never gh's", async () => {
    const { sent, reply } = await relayed(
      { url: "https://route.example.invalid/github/", token: "route-token" },
      {
        path: "/repos/acme/widgets/pulls?state=open",
        host: "api.github.com",
        headers: { ...AS_THREAD, accept: "application/vnd.github+json" },
      },
    );
    expect(reply.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(
      "https://route.example.invalid/github/api/repos/acme/widgets/pulls?state=open",
    );
    expect(sent[0]!.headers["authorization"]).toBe("Bearer route-token");
    expect(sent[0]!.headers["x-gram-upstream-host"]).toBe("api.github.com");
    expect(sent[0]!.headers["accept"]).toBe("application/vnd.github+json");
    expect(sent[0]!.headers["x-gram-thread"]).toBe("thr_1");
  });

  it("refuses a call made for no thread, and sends nothing", async () => {
    for (const authorization of [undefined, "token gram-relay", "token ghp_realtoken"]) {
      const { sent, reply } = await relayed(
        { url: "https://route.example.invalid", token: "route-token" },
        {
          path: "/repos/acme/widgets/pulls/1",
          host: "api.github.com",
          headers: {
            ...(authorization === undefined ? {} : { authorization }),
            "x-gram-thread": "thr_1",
          },
        },
      );
      expect(reply.status).toBe(403);
      expect(reply.body).toContain(NO_THREAD);
      expect(sent).toHaveLength(0);
    }
  });

  it("names the thread a call was made for, and sends its body on", async () => {
    const { sent } = await relayed(
      { url: "https://route.example.invalid", token: "route-token" },
      {
        method: "POST",
        path: "/graphql",
        host: "api.github.com",
        headers: { authorization: "token gram-thread:thr_123", "content-type": "application/json" },
        body: '{"query":"mutation{}"}',
      },
    );
    expect(sent[0]!.headers["x-gram-thread"]).toBe("thr_123");
    expect(sent[0]!.headers["authorization"]).toBe("Bearer route-token");
    expect(sent[0]!.body).toBe('{"query":"mutation{}"}');
  });

  it("drops a thread header gh was given rather than trust it", async () => {
    const { sent } = await relayed(
      { url: "https://route.example.invalid", token: "route-token" },
      {
        path: "/user",
        host: "api.github.com",
        headers: { ...AS_THREAD, "x-gram-thread": "someone-else" },
      },
    );
    expect(sent[0]!.headers["x-gram-thread"]).toBe("thr_1");
  });

  it("reads a token file on each call", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "gram-relay-")), "token");
    writeFileSync(file, "first-token\n");
    const endpoint = { url: "https://route.example.invalid", tokenFile: file };
    const one = await relayed(endpoint, { path: "/x", host: "api.github.com", headers: AS_THREAD });
    writeFileSync(file, "second-token\n");
    const two = await relayed(endpoint, { path: "/x", host: "api.github.com", headers: AS_THREAD });
    expect(one.sent[0]!.headers["authorization"]).toBe("Bearer first-token");
    expect(two.sent[0]!.headers["authorization"]).toBe("Bearer second-token");
  });

  it("says that a merge never reached GitHub only where the route wasn't connected to", async () => {
    for (const code of ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"])
      expect(await codeAfter(because(code))).toBe("merge_not_made");
    for (const error of [
      because("ECONNRESET"),
      because("UND_ERR_SOCKET"),
      new DOMException("Timed out", "TimeoutError"),
    ])
      expect(await codeAfter(error)).toBeUndefined();
  });

  it("refuses a host that isn't GitHub's, and sends nothing", async () => {
    const { sent, reply } = await relayed(
      { url: "https://route.example.invalid", token: "route-token" },
      { path: "/", host: "example.com" },
    );
    expect(reply.status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("maps codeload to its own part and hands a redirect back as it came", async () => {
    const { sent, reply } = await relayed(
      { url: "https://route.example.invalid", token: "route-token" },
      { path: "/acme/widgets/tar.gz/main", host: "codeload.github.com", headers: AS_THREAD },
      () =>
        new Response(null, { status: 302, headers: { location: "https://elsewhere.invalid/" } }),
    );
    expect(sent[0]!.url).toBe("https://route.example.invalid/codeload/acme/widgets/tar.gz/main");
    expect(reply.status).toBe(302);
  });
});

describe("a call that can wait", () => {
  it("is a read alone, and never what changes something", () => {
    const none = Buffer.alloc(0);
    expect(onlyReads("GET", "/repos/acme/widgets/pulls/1", none)).toBe(true);
    expect(onlyReads("POST", "/graphql", query("query A { viewer { login } }"))).toBe(true);
    expect(onlyReads("POST", "/graphql", query("mutation M { mergePullRequest }"))).toBe(false);
    expect(onlyReads("POST", "/graphql", query("query A { a }\nmutation M { b }"))).toBe(false);
    expect(onlyReads("POST", "/graphql", Buffer.from("not json"))).toBe(false);
    expect(onlyReads("PUT", "/repos/acme/widgets/pulls/1/merge", none)).toBe(false);
    expect(onlyReads("POST", "/repos/acme/widgets/actions/runs/1/rerun", none)).toBe(false);
  });

  it("says so to the route, whatever gh was given", async () => {
    expect(await marked({ path: "/repos/acme/widgets/pulls/1" })).toBe("1");
    const awaited = { authorization: "token gram-awaited:thr_1" };
    expect(await marked({ path: "/repos/acme/widgets/actions/runs/1" }, awaited)).toBeUndefined();
    expect(
      await marked({ method: "POST", path: "/graphql", body: '{"query":"mutation{}"}' }),
    ).toBeUndefined();
  });

  it("says so in its TLS handshake, and fails when a front drops it there", async () => {
    let hello = "";
    const front = createSocketServer((socket) => {
      socket.on("error", () => undefined);
      socket.once("data", (first) => {
        hello = first.toString("latin1");
        socket.destroy();
      });
    });
    const port = await listening(front);
    const { reply } = await relayedFor(`https://127.0.0.1:${port}`);
    expect(reply).toBe(502);
    expect(hello).toContain(CAN_WAIT_HEADER);
  });

  it("is answered as any other by a route that knows nothing of it", async () => {
    const folder = mkdtempSync(join(tmpdir(), "gram-relay-tls-"));
    const [key, cert] = [join(folder, "key"), join(folder, "cert")];
    const args = `req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout ${key} -out ${cert}`;
    execFileSync("openssl", args.split(" "), { stdio: "ignore" });
    const route = createTlsServer(
      { key: readFileSync(key), cert: readFileSync(cert) },
      (req, res) => {
        if (req.url === "/none") return void res.writeHead(204).end();
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
          res.writeHead(422, { "x-ratelimit-remaining": "7" });
          res.end(`${req.method} ${body} ${req.headers["accept-encoding"]}`);
        });
      },
    );
    const port = await listening(route);
    const ask = (path: string) =>
      sendWaiting(
        `https://localhost:${port}${path}`,
        {
          method: "POST",
          headers: { [CAN_WAIT_HEADER]: "1", "accept-encoding": "gzip" },
          body: new Uint8Array(Buffer.from("asked")),
          signal: AbortSignal.timeout(5000),
        },
        { ca: readFileSync(cert) },
      );
    const answer = await ask("/graphql");
    expect(answer.status).toBe(422);
    expect(answer.headers.get("x-ratelimit-remaining")).toBe("7");
    expect(await answer.text()).toBe("POST asked identity");
    expect((await ask("/none")).status).toBe(204);
  });
});

describe("a thread's handle", () => {
  it("is read back only from gh's own token form", () => {
    expect(callerOfAuthorization("token gram-thread:thr_1")).toEqual({
      thread: "thr_1",
      canWait: true,
    });
    expect(callerOfAuthorization("Bearer gram-awaited:thr_1")).toEqual({
      thread: "thr_1",
      canWait: false,
    });
    expect(callerOfAuthorization("token gram-relay")).toBeUndefined();
    expect(callerOfAuthorization("token ghp_realtoken")).toBeUndefined();
    expect(callerOfAuthorization("token gram-thread:bad id")).toBeUndefined();
    expect(callerOfAuthorization(undefined)).toBeUndefined();
  });

  it("is not set where no relay runs, so a person's own gh sign-in stands", () => {
    expect(ghThreadEnv("thr_1")).toEqual({});
  });

  it("points gh at the socket", () => {
    expect(ghConfig("/data/github-relay/gh.sock")).toContain(
      'http_unix_socket: "/data/github-relay/gh.sock"',
    );
  });
});
