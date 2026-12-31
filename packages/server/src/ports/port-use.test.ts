import { createServer } from "node:http";
import { describe, expect, it } from "@effect/vitest";
import { HostId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { makeOnDemandHosts } from "../embedding/on-demand.ts";
import { connectionUse, tellUse, toldNowAndThen, USE_TOLD_EVERY_MS } from "./port-use.ts";

const request = (line: string, ...headers: ReadonlyArray<string>) =>
  Buffer.from([`${line} HTTP/1.1`, "Host: localhost:5173", ...headers, "", ""].join("\r\n"));
const PAGE = request("GET /", "Accept: text/html,application/xhtml+xml,*/*;q=0.8");
const POLL = request("GET /api/state", "Accept: application/json");
const RELOAD = request("GET /?token=x", "Connection: Upgrade", "Upgrade: websocket");
const SUBMIT = request("POST /api/notes", "Content-Length: 5");
const BYTES = Buffer.from([0x81, 0x84, 1, 2, 3, 4, 5, 6, 7, 8]);

const read = (...frames: ReadonlyArray<Uint8Array>) => frames.map(connectionUse());

describe("what a caller sends into a port", () => {
  it("is a person's where it opens a page, submits something or isn't HTTP", () => {
    expect(read(PAGE)).toEqual([true]);
    expect(read(SUBMIT, Buffer.from("hello"))).toEqual([true, true]);
    expect(read(BYTES, BYTES)).toEqual([true, true]);
  });

  it("isn't where a page left open sends it by itself", () => {
    expect(read(POLL, POLL)).toEqual([false, false]);
    expect(read(RELOAD, BYTES, BYTES)).toEqual([false, false, false]);
  });

  it("is judged request by request on a connection kept open", () => {
    expect(read(PAGE, POLL, SUBMIT, RELOAD, BYTES)).toEqual([true, false, true, false, false]);
  });
});

describe("a machine's use", () => {
  it.effect("is told at most once in a while, each machine by itself", () =>
    Effect.gen(function* () {
      const told: HostId[] = [];
      const inUse = toldNowAndThen((id) => Effect.sync(() => void told.push(id)));
      const [one, two] = [HostId.make("m-1"), HostId.make("m-2")];
      yield* inUse(one);
      yield* inUse(one);
      yield* inUse(two);
      expect(told).toEqual([one, two]);
      yield* TestClock.adjust(USE_TOLD_EVERY_MS - 1);
      yield* inUse(one);
      expect(told).toHaveLength(2);
      yield* TestClock.adjust(1);
      yield* inUse(one);
      expect(told).toEqual([one, two, one]);
    }),
  );

  it.live("is told to the provider by the machine's name, and an older provider's 404 let be", () =>
    Effect.gen(function* () {
      const asked: Array<{ path: string | undefined; body: unknown }> = [];
      let status = 200;
      const server = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<ReturnType<typeof createServer>>((resolve) => {
              const made = createServer((req, res) => {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", () => {
                  asked.push({ path: req.url, body: JSON.parse(body) });
                  res.writeHead(status).end("{}");
                });
              });
              made.listen(0, "127.0.0.1", () => resolve(made));
            }),
        ),
        (made) => Effect.promise(() => new Promise((resolve) => made.close(resolve))),
      );
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      const hosts = makeOnDemandHosts({ url: `http://127.0.0.1:${port}`, token: "t".repeat(32) });
      for (status of [200, 404, 503]) yield* tellUse(hosts, { name: "box", onDemand: "thread" });
      const told = { path: "/hosts/use", body: { name: "box" } };
      expect(asked).toEqual([told, told, told]);
      yield* tellUse(hosts, undefined);
      yield* tellUse(hosts, { name: "joined" });
      yield* tellUse(hosts, { name: "far", onDemand: "worker", via: "https://server.example" });
      expect(asked).toHaveLength(3);
    }).pipe(Effect.scoped),
  );
});
