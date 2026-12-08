// A host an embedder starts for one run (`PairedMachine.owner`, a subject no person signs in with)
// and the thread its platform starts there by name: a whole server behind a synthetic proxy. The
// platform's own call (`POST /threads/from-profile`) carries no person and is the server's own
// work, so it reaches the run's machine; no one else's statement gets as far as the route.
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, layer } from "@effect/vitest";
import { PROFILE_START_PATH } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ServerConfig } from "../config.ts";
import { gitPlatformTest } from "../git/platform.ts";
import { removeDir } from "../git/test-repo.ts";
import { generateHostKey } from "../host/machine-keys.ts";
import { NOT_YOUR_MACHINE } from "../host/ownership.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { HttpServer } from "../platform/unstable.ts";
import { makeFakeAgentAdapter } from "../runtime/fake-agent.ts";
import { TurnHooks } from "../runtime/hooks.ts";
import { TEST_CONFIG } from "../runtime/test-harness.ts";
import { IDENTITY_HEADER, SERVICE_TYP } from "./fronted-identity.ts";
import { makeTestProxy } from "./fronted-identity.testing.ts";
import { MACHINES_LIST_PATH } from "./machine-routes.ts";
import { serverPort, ServerLayer } from "./server.ts";

const proxy = makeTestProxy();
const dataDir = mkdtempSync(join(tmpdir(), "gram-run-host-start-"));

const server = ServerLayer.pipe(
  Layer.provideMerge(makeFakeAgentAdapter({ reply: "echo" })),
  Layer.provide(TurnHooks.layerNoop),
  Layer.provide(gitPlatformTest()),
  Layer.provide(
    ServerConfig.layer({
      ...TEST_CONFIG,
      dataDir,
      frontedIdentity: proxy.config,
      embedding: true,
    }),
  ),
  Layer.orDie,
);

const post = (port: number, body: string, headers: Record<string, string>) =>
  Effect.promise(
    () =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest(
          {
            host: "127.0.0.1",
            port,
            path: PROFILE_START_PATH,
            method: "POST",
            agent: false,
            headers: {
              "content-type": "application/json",
              "content-length": String(Buffer.byteLength(body)),
              ...headers,
            },
          },
          (res) => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => (text += chunk));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
          },
        );
        req.on("error", reject);
        req.end(body);
      }),
  );

describe("a thread started on a run's machine", () => {
  afterAll(() => removeDir(dataDir));

  layer(server, { excludeTestServices: true })("with fronted sign-in", (it) => {
    it.effect("is the platform's own service's to start, and no person's", () =>
      Effect.gen(function* () {
        const port = serverPort(yield* HttpServer.HttpServer);
        // Provided by the server layer, which doesn't name it among what it gives.
        const remote = Option.getOrThrow(yield* Effect.serviceOption(RemoteHosts));
        const provisioned = remote.machines.provision({
          name: "run-box",
          platform: "linux",
          publicKey: generateHostKey().publicKey,
          owner: "run/3f9c",
          person: "user-ada",
          onDemand: "thread",
        });
        if (provisioned.kind !== "provisioned") throw new Error("not provisioned");
        const body = JSON.stringify({
          profile: {
            version: 1,
            agent: "claude",
            charter: "Synthetic charter.",
            model: { model: "fake-model" },
            connectors: {},
            workplace: { kind: "scratch" },
          },
          threadId: "6b1d2a90-3c4e-4f5a-8b6c-7d8e9f0a1b3a",
          hostId: provisioned.machine.id,
        });
        const host = { host: `127.0.0.1:${port}`, origin: proxy.config.origin };
        const service = (path: string, key?: KeyObject) => ({
          ...host,
          [IDENTITY_HEADER]: proxy.statement(
            { sub: "platform", role: "service", path },
            { header: { typ: SERVICE_TYP }, ...(key === undefined ? {} : { key }) },
          ),
        });

        // The service gets past the owner's check: the run's machine is just not online here.
        const started = yield* post(port, body, service(PROFILE_START_PATH));
        expect(started.status, started.body).toBe(409);
        expect(started.body).not.toContain(NOT_YOUR_MACHINE);

        // No statement, one signed with another key, one made for another path, and a person's
        // (another's, or the one the run acts for) each stop before the route.
        const stranger = generateKeyPairSync("ed25519").privateKey;
        expect((yield* post(port, body, host)).status).toBe(401);
        expect((yield* post(port, body, service(PROFILE_START_PATH, stranger))).status).toBe(401);
        expect((yield* post(port, body, service(MACHINES_LIST_PATH))).status).toBe(403);
        for (const sub of ["user-grace", "user-ada"])
          expect(
            (yield* post(port, body, {
              ...host,
              [IDENTITY_HEADER]: proxy.statement({ sub, name: sub, role: "member" }),
            })).status,
          ).toBe(403);
      }),
    );
  });
});
