import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { existsSync, readdirSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ServerConfig } from "../config.ts";
import { EventHub } from "../events/event-hub.ts";
import { TEST_CONFIG } from "../runtime/test-config.ts";
import { Embedding } from "./embedding.ts";
import {
  attachmentKey,
  changesKey,
  DELETES_FILE,
  ObjectStore,
  ObjectStoreLive,
  outputKey,
} from "./object-store.ts";

const TOKEN = "object-store-token-0123456789abcdef";

interface Bucket {
  readonly server: Server;
  readonly url: string;
  readonly objects: Map<string, Buffer>;
  /** Each call as `METHOD path`, in order. */
  readonly calls: Array<string>;
  readonly auths: Set<string | undefined>;
  status: number | undefined;
  /** The one method it refuses. */
  refused?: string | undefined;
}

/** An object store kept in memory, speaking the calls the server makes. */
const bucket = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<Bucket>((resolve) => {
        const objects = new Map<string, Buffer>();
        const calls: Array<string> = [];
        const auths = new Set<string | undefined>();
        const server = createServer((req, res) => {
          const chunks: Array<Buffer> = [];
          req.on("data", (chunk: Buffer) => chunks.push(chunk));
          req.on("end", () => {
            const url = new URL(req.url ?? "", "http://store");
            calls.push(`${req.method} ${req.url}`);
            auths.add(req.headers.authorization);
            if (state.status !== undefined) return void res.writeHead(state.status).end();
            if (state.refused === req.method) return void res.writeHead(503).end();
            const prefix = url.searchParams.get("prefix");
            const key = decodeURIComponent(url.pathname.replace("/v1/objects/", ""));
            if (prefix !== null) {
              const keys = [...objects.keys()].filter((each) => each.startsWith(prefix));
              if (req.method === "DELETE") for (const each of keys) objects.delete(each);
              return void res
                .writeHead(200, { "content-type": "application/json" })
                .end(JSON.stringify({ keys }));
            }
            if (req.method === "PUT") {
              objects.set(key, Buffer.concat(chunks));
              return void res.writeHead(204).end();
            }
            const found = objects.get(key);
            if (found === undefined) return void res.writeHead(404).end();
            res.writeHead(200).end(found);
          });
        });
        const state: Bucket = {
          server,
          url: "",
          objects,
          calls,
          auths,
          status: undefined,
        };
        server.listen(0, "127.0.0.1", () =>
          resolve(
            Object.assign(state, {
              url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
            }),
          ),
        );
      }),
  ),
  ({ server }) => Effect.promise(() => new Promise((resolve) => server.close(resolve))),
);

const dataDir = Effect.acquireRelease(
  // Its real path: a temp folder is reached through a link on some systems.
  Effect.promise(async () => realpath(await mkdtemp(join(tmpdir(), "gram-objects-")))),
  (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
);

const put = (path: string, text: string) =>
  Effect.promise(async () => {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, text);
  });

/** A server's object store over `dir`, for as long as `use` runs. */
const withStore = <A, E>(
  dir: string,
  options: { readonly url?: string; readonly on?: boolean },
  use: (
    store: (typeof ObjectStore)["Service"],
    hub: EventHub["Service"],
  ) => Effect.Effect<A, E, Scope.Scope>,
) =>
  Effect.gen(function* () {
    return yield* use(yield* ObjectStore, yield* EventHub);
  }).pipe(
    Effect.provide(
      ObjectStoreLive.pipe(
        Layer.provideMerge(EventHub.layer),
        Layer.provide(
          Embedding.layerOf(
            options.url === undefined ? {} : { objectStore: { url: options.url, token: TOKEN } },
            Effect.succeed(options.on ?? true),
          ),
        ),
        Layer.provide(ServerConfig.layer({ ...TEST_CONFIG, dataDir: dir })),
      ),
    ),
    Effect.scoped,
  );

const eventually = (what: string, check: () => boolean) =>
  Effect.gen(function* () {
    for (let tries = 0; tries < 100; tries++) {
      if (check()) return;
      yield* Effect.sleep("20 millis");
    }
    return yield* Effect.die(`never: ${what}`);
  });

const T1 = "thread-1" as ThreadId;

describe("ObjectStore", () => {
  it.live(
    "never sends a companion's picture of a window, only the thread's other attachments",
    () =>
      Effect.gen(function* () {
        const store = yield* bucket;
        const dir = yield* dataDir;
        const thread = join(dir, "attachments", T1);
        yield* put(join(thread, "captures", "ab-Firefox.png"), "a picture of a window");
        yield* put(join(thread, "ab-captures.txt"), "an attachment");
        yield* put(join(thread, "tool", "captures", "b.png"), "a tool's image");
        yield* withStore(dir, { url: store.url }, (objects) => objects.sweep);
        expect([...store.objects.keys()].toSorted()).toEqual([
          `attachments/${T1}/ab-captures.txt`,
          `attachments/${T1}/tool/captures/b.png`,
        ]);
      }),
  );

  it.live("writes a text and reads it back, and says when the store didn't answer", () =>
    Effect.gen(function* () {
      const store = yield* bucket;
      const dir = yield* dataDir;
      const key = changesKey(T1);
      yield* withStore(dir, { url: store.url, on: false }, (objects) =>
        Effect.gen(function* () {
          yield* objects.write(key, "off");
          expect(yield* objects.read(key)).toBeUndefined();
        }),
      );
      expect(store.calls).toEqual([]);
      yield* withStore(dir, { url: store.url }, (objects, hub) =>
        Effect.gen(function* () {
          expect(yield* objects.read(key)).toBeUndefined();
          yield* objects.write(key, "blåbær");
          expect(yield* objects.read(key)).toBe("blåbær");
          store.status = 503;
          expect((yield* Effect.flip(objects.read(key))).status).toBe(503);
          expect((yield* Effect.flip(objects.write(key, "b"))).status).toBe(503);
          store.status = undefined;
          yield* hub.publish({ type: "thread.removed", threadId: T1 });
          yield* eventually("its changes deleted", () => !store.objects.has(key));
        }),
      );
    }),
  );

  it.live("sends nothing with no store configured, or with the hosted features off", () =>
    Effect.gen(function* () {
      const store = yield* bucket;
      const dir = yield* dataDir;
      const file = join(dir, "attachments", T1, "a.txt");
      yield* put(file, "a");
      for (const options of [{}, { url: store.url, on: false }]) {
        yield* withStore(dir, options, (objects) =>
          Effect.gen(function* () {
            yield* objects.sweep;
            yield* objects.put(outputKey(T1, "/work/out.png"), file);
            expect(yield* objects.fetch("attachments/thread-1/gone.txt", join(dir, "gone"))).toBe(
              false,
            );
            yield* Effect.sleep("100 millis");
          }),
        );
      }
      expect(store.calls).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live("sends each attachment and doc once per change, and never a draft's", () =>
    Effect.gen(function* () {
      const store = yield* bucket;
      const dir = yield* dataDir;
      const file = join(dir, "attachments", T1, "1a2b-shot.png");
      yield* put(file, "first");
      yield* put(join(dir, "attachments", "_drafts", "d1", "draft.txt"), "staged");
      yield* put(join(dir, "docs", "ws-1", "plan-0a1b2c.doc"), "{}\n# Plan");
      yield* put(join(dir, "docs", "ws-1", "plan-0a1b2c.doc.tmp"), "half");

      yield* withStore(dir, { url: store.url }, (objects) =>
        Effect.gen(function* () {
          yield* objects.sweep;
          expect([...store.objects.keys()].toSorted()).toEqual([
            "attachments/thread-1/1a2b-shot.png",
            "docs/ws-1/plan-0a1b2c.doc",
          ]);
          expect(store.auths).toEqual(new Set([`Bearer ${TOKEN}`]));
          const sent = store.calls.length;
          yield* objects.sweep;
          expect(store.calls.length).toBe(sent);

          yield* put(file, "second, longer");
          yield* objects.sweep;
          expect(store.objects.get("attachments/thread-1/1a2b-shot.png")?.toString()).toBe(
            "second, longer",
          );
        }),
      );
      // What was sent is remembered through a restart.
      const sent = store.calls.length;
      yield* withStore(dir, { url: store.url }, (objects) => objects.sweep);
      expect(store.calls.length).toBe(sent);
    }).pipe(Effect.scoped),
  );

  it.live("sends a failed file again, and deletes a closed thread's objects", () =>
    Effect.gen(function* () {
      const store = yield* bucket;
      const dir = yield* dataDir;
      const file = join(dir, "attachments", T1, "a.txt");
      const output = join(dir, "checkout", "report.pdf");
      yield* put(file, "a");
      yield* put(output, "pdf");
      yield* put(join(dir, "attachments", "thread-2", "b.txt"), "b");

      yield* withStore(dir, { url: store.url }, (objects, hub) =>
        Effect.gen(function* () {
          store.status = 503;
          yield* objects.sweep;
          expect(store.objects.size).toBe(0);
          store.status = undefined;
          yield* objects.sweep;
          yield* objects.put(outputKey(T1, output), output);
          yield* eventually("the output sent", () => store.objects.size === 3);
          expect(
            [...store.objects.keys()].some((key) =>
              /^outputs\/thread-1\/[0-9a-f]{16}\/report\.pdf$/.test(key),
            ),
          ).toBe(true);

          // What the deployment keeps of each thread's agent sessions goes with its thread too.
          store.objects.set(`sessions/${T1}/claude/s.jsonl`, Buffer.from("{}"));
          store.objects.set("sessions/thread-2/claude/s.jsonl", Buffer.from("{}"));

          yield* hub.publish({ type: "thread.removed", threadId: T1 });
          yield* eventually("the thread's objects deleted", () => store.objects.size === 2);
          expect([...store.objects.keys()].toSorted()).toEqual([
            "attachments/thread-2/b.txt",
            "sessions/thread-2/claude/s.jsonl",
          ]);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.live("sends a file staged from another machine once per stamp, and keeps no copy", () =>
    Effect.gen(function* () {
      const store = yield* bucket;
      const dir = yield* dataDir;
      const key = outputKey(T1, "/work/repo/report.pdf");
      let staged = 0;
      const stage = (text: string) => (path: string) =>
        Effect.promise(async () => {
          staged += 1;
          await writeFile(path, text);
          return true;
        });

      yield* withStore(dir, { url: store.url }, (objects, hub) =>
        Effect.gen(function* () {
          expect(yield* objects.on).toBe(true);
          yield* objects.putStaged(key, "3:1000", stage("pdf"));
          yield* eventually("the staged output sent", () => store.objects.size === 1);
          expect(store.objects.get(key)?.toString()).toBe("pdf");
          // The same stamp again asks for nothing; a new one sends the file again.
          yield* objects.putStaged(key, "3:1000", stage("pdf"));
          yield* objects.putStaged(key, "4:2000", stage("pdf2"));
          yield* eventually("the change sent", () => store.objects.get(key)?.toString() === "pdf2");
          expect(staged).toBe(2);
          // One that couldn't be read sends nothing, and one the store refused is asked again.
          yield* objects.putStaged(key, "5:3000", () => Effect.succeed(false));
          store.status = 503;
          const puts = () => store.calls.filter((call) => call.startsWith("PUT ")).length;
          const before = puts();
          yield* objects.putStaged(key, "6:4000", stage("pdf-33"));
          // Staged is not yet sent: wait for the store to refuse the send itself, or the store may
          // take it once it is back and leave nothing to ask again.
          yield* eventually("the refused send tried", () => staged === 3 && puts() > before);
          store.status = undefined;
          yield* objects.putStaged(key, "6:4000", stage("pdf-33"));
          yield* eventually(
            "the refused one sent",
            () => store.objects.get(key)?.toString() === "pdf-33",
          );
          expect(staged).toBe(4);
          yield* eventually(
            "the staged copies removed",
            () => readdirSync(join(dir, "object-store-staging")).length === 0,
          );
          // Deleted with its thread, as an output copied from this disk is.
          yield* hub.publish({ type: "thread.removed", threadId: T1 });
          yield* eventually("the thread's objects deleted", () => store.objects.size === 0);
        }),
      );
      // Nothing is asked with the hosted features off.
      yield* withStore(dir, { url: store.url, on: false }, (objects) =>
        Effect.gen(function* () {
          expect(yield* objects.on).toBe(false);
          yield* objects.putStaged(key, "9:9000", stage("late"));
          yield* Effect.sleep("100 millis");
        }),
      );
      expect(staged).toBe(4);
      expect(store.objects.size).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.live("sends nothing from behind a link put there after the file was checked", () =>
    Effect.gen(function* () {
      const store = yield* bucket;
      const dir = yield* dataDir;
      const output = join(dir, "checkout", "out", "report.txt");
      yield* put(output, "mine");
      yield* put(join(dir, "elsewhere", "report.txt"), "not the thread's");
      yield* put(join(dir, "attachments", T1, "sub", "a.txt"), "mine too");

      yield* withStore(dir, { url: store.url }, (objects) =>
        Effect.gen(function* () {
          // The folders are swapped for links after the paths were judged.
          yield* Effect.promise(async () => {
            await rename(join(dir, "checkout", "out"), join(dir, "checkout", "was"));
            await symlink(join(dir, "elsewhere"), join(dir, "checkout", "out"));
            await rm(join(dir, "attachments", T1, "sub"), { recursive: true });
            await symlink(join(dir, "elsewhere"), join(dir, "attachments", T1, "sub"));
          });
          yield* objects.put(outputKey(T1, output), output);
          yield* objects.sweep;
          yield* Effect.sleep("200 millis");
          expect([...store.objects.keys()]).toEqual([]);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.live("deletes a closed thread's objects later when the store was down", () =>
    Effect.gen(function* () {
      const store = yield* bucket;
      const dir = yield* dataDir;
      yield* put(join(dir, "attachments", T1, "a.txt"), "a");
      yield* withStore(dir, { url: store.url }, (objects, hub) =>
        Effect.gen(function* () {
          yield* objects.sweep;
          expect(store.objects.size).toBe(1);
          store.status = 503;
          yield* hub.publish({ type: "thread.removed", threadId: T1 });
          yield* eventually("the delete tried", () =>
            store.calls.some((call) => call.startsWith("DELETE")),
          );
          yield* Effect.promise(() => rm(join(dir, "attachments", T1), { recursive: true }));
        }),
      );
      // Through a restart: the next walk asks again.
      store.status = undefined;
      yield* withStore(dir, { url: store.url }, (objects) => objects.sweep);
      expect(store.objects.size).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.live("brings docs back to a fresh disk at start, and an attachment when asked", () =>
    Effect.gen(function* () {
      const store = yield* bucket;
      const dir = yield* dataDir;
      store.objects.set("docs/ws-1/plan-0a1b2c.doc", Buffer.from("{}\n# Plan"));
      store.objects.set("docs/../../escape.doc", Buffer.from("no"));
      store.objects.set("attachments/thread-1/a.txt", Buffer.from("kept"));

      yield* withStore(dir, { url: store.url }, (objects) =>
        Effect.gen(function* () {
          expect(
            yield* Effect.promise(() =>
              readFile(join(dir, "docs", "ws-1", "plan-0a1b2c.doc"), "utf8"),
            ),
          ).toBe("{}\n# Plan");
          expect(existsSync(join(dir, "..", "escape.doc"))).toBe(false);

          const path = join(dir, "attachments", T1, "a.txt");
          expect(existsSync(path)).toBe(false);
          const key = attachmentKey(dir, T1, path)!;
          expect(key).toBe("attachments/thread-1/a.txt");
          expect(yield* objects.fetch(key, path)).toBe(true);
          expect(yield* Effect.promise(() => readFile(path, "utf8"))).toBe("kept");
          expect(yield* objects.fetch("attachments/thread-1/none.txt", join(dir, "none"))).toBe(
            false,
          );
          // Nothing that came from the store is sent back to it.
          yield* objects.sweep;
          expect(store.calls.filter((call) => call.startsWith("PUT"))).toEqual([]);
        }),
      );
      // Restored once: the next start doesn't list again.
      const lists = () => store.calls.filter((call) => call.includes("?prefix=docs")).length;
      expect(lists()).toBe(1);
      yield* withStore(dir, { url: store.url }, () => Effect.void);
      expect(lists()).toBe(1);
      expect(attachmentKey(dir, T1, join(dir, "attachments", "thread-2", "b.txt"))).toBeUndefined();
      expect(attachmentKey(dir, T1, join(dir, "attachments", T1, "..", "x"))).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.live("keeps docs archived and deleted, with their history, over a lost disk", () =>
    Effect.gen(function* () {
      const store = yield* bucket;
      const dir = yield* dataDir;
      const docs = join(dir, "docs", "ws-1");
      yield* put(join(docs, "plan.doc"), "plan");
      yield* put(join(docs, "gone.doc"), "gone");
      yield* put(join(docs, ".tmp-1", "x.doc"), "half");
      yield* put(join(docs, "history", "plan", "1.doc"), "first plan");
      yield* withStore(dir, { url: store.url }, (objects) =>
        Effect.gen(function* () {
          yield* objects.sweep;
          yield* put(join(docs, "archive", "plan.doc"), "plan, archived");
          yield* Effect.promise(() => rm(join(docs, "plan.doc")));
          yield* Effect.promise(() => rm(join(docs, "gone.doc")));
        }),
      );
      const left = ["docs/ws-1/archive/plan.doc", "docs/ws-1/history/plan/1.doc"];
      expect([...store.objects.keys()].toSorted()).toEqual(left);
      const fresh = yield* dataDir;
      yield* withStore(fresh, { url: store.url }, () => Effect.void);
      expect(left.every((key) => existsSync(join(fresh, key)))).toBe(true);
      expect(existsSync(join(fresh, "docs", "ws-1", "plan.doc"))).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.live("deletes nothing of a moved doc until its new copy is kept", () =>
    Effect.gen(function* () {
      const store = yield* bucket;
      const dir = yield* dataDir;
      const docs = join(dir, "docs", "ws-1");
      yield* put(join(docs, "plan.doc"), "plan");
      yield* put(join(docs, "gone.doc"), "gone");
      yield* withStore(dir, { url: store.url }, (objects) =>
        Effect.gen(function* () {
          yield* objects.sweep;
          yield* put(join(docs, "archive", "plan.doc"), "plan");
          yield* Effect.promise(() => rm(join(docs, "plan.doc")));
          yield* Effect.promise(() => rm(join(docs, "gone.doc")));
          store.refused = "PUT";
          yield* objects.sweep;
          expect([...store.objects.keys()]).toEqual(["docs/ws-1/plan.doc"]);
          store.refused = undefined;
          yield* objects.sweep;
          expect([...store.objects.keys()]).toEqual(["docs/ws-1/archive/plan.doc"]);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.live("keeps a doc's last copy until it has replaced an older one it was moved over", () =>
    Effect.gen(function* () {
      const store = yield* bucket;
      const dir = yield* dataDir;
      const docs = join(dir, "docs", "ws-1");
      yield* put(join(docs, "plan.doc"), "the new plan");
      yield* put(join(docs, "archive", "plan.doc"), "old");
      yield* withStore(dir, { url: store.url }, (objects) =>
        Effect.gen(function* () {
          yield* objects.sweep;
          yield* put(join(docs, "archive", "plan.doc"), "the new plan");
          yield* Effect.promise(() => rm(join(docs, "plan.doc")));
          store.refused = "PUT";
          yield* objects.sweep;
          expect(store.objects.has("docs/ws-1/plan.doc")).toBe(true);
          store.refused = undefined;
          yield* objects.sweep;
          expect([...store.objects.keys()]).toEqual(["docs/ws-1/archive/plan.doc"]);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.live("keeps a doc put back where its deletion was still owed", () =>
    Effect.gen(function* () {
      const store = yield* bucket;
      const dir = yield* dataDir;
      const doc = join(dir, "docs", "ws-1", "plan.doc");
      yield* put(doc, "plan");
      yield* withStore(dir, { url: store.url }, (objects) =>
        Effect.gen(function* () {
          yield* objects.sweep;
          yield* Effect.promise(() => rm(doc));
          store.refused = "DELETE";
          yield* objects.sweep;
          expect(existsSync(join(dir, DELETES_FILE))).toBe(true);
          yield* put(doc, "plan, put back");
          yield* objects.sweep;
          store.refused = undefined;
          yield* objects.sweep;
        }),
      );
      expect(String(store.objects.get("docs/ws-1/plan.doc"))).toBe("plan, put back");
      expect(existsSync(join(dir, DELETES_FILE))).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.live("has a file kept before it says so", () =>
    Effect.gen(function* () {
      const store = yield* bucket;
      const dir = yield* dataDir;
      const file = join(dir, "attachments", T1, "a.txt");
      yield* put(file, "a");
      yield* put(join(dir, "elsewhere.txt"), "not a kept folder's");
      yield* withStore(dir, { url: store.url }, (objects) =>
        Effect.gen(function* () {
          yield* objects.keep(file);
          expect([...store.objects.keys()]).toEqual([`attachments/${T1}/a.txt`]);
          yield* objects.keep(join(dir, "elsewhere.txt"));
          yield* objects.keep(join(dir, "attachments", T1, "none.txt"));
          store.status = 503;
          yield* put(file, "changed");
          yield* objects.keep(file);
          store.status = undefined;
        }),
      );
      expect(store.objects.size).toBe(1);
      expect(String(store.objects.get(`attachments/${T1}/a.txt`))).toBe("changed");
    }).pipe(Effect.scoped),
  );

  it.live(
    "goes on bringing files back after a start whose store was down, over none made meanwhile",
    () =>
      Effect.gen(function* () {
        const store = yield* bucket;
        const dir = yield* dataDir;
        store.objects.set("docs/ws-1/a.doc", Buffer.from("a"));
        store.objects.set("docs/ws-1/b.doc", Buffer.from("b"));
        store.status = 503;
        yield* withStore(dir, { url: store.url }, (objects) =>
          Effect.gen(function* () {
            yield* put(join(dir, "docs", "ws-1", "b.doc"), "b, written since");
            store.status = undefined;
            yield* eventually("a.doc", () => existsSync(join(dir, "docs", "ws-1", "a.doc")));
            yield* objects.sweep;
          }),
        );
        expect(String(store.objects.get("docs/ws-1/b.doc"))).toBe("b, written since");
      }).pipe(Effect.scoped),
    15_000,
  );

  it.live("remembers what is to be deleted when its disk is lost before the store answers", () =>
    Effect.gen(function* () {
      const store = yield* bucket;
      const dir = yield* dataDir;
      const key = `sessions/${T1}/s.jsonl`;
      store.objects.set(key, Buffer.from("a session"));
      yield* withStore(dir, { url: store.url }, (objects) =>
        Effect.gen(function* () {
          store.status = 503;
          yield* objects.removeUnder(`sessions/${T1}/`);
        }),
      );
      store.status = undefined;
      const fresh = yield* dataDir;
      yield* Effect.promise(() => rename(join(dir, DELETES_FILE), join(fresh, DELETES_FILE)));
      yield* withStore(fresh, { url: store.url }, (objects) => objects.sweep);
      expect(store.objects.has(key)).toBe(false);
      expect(existsSync(join(fresh, DELETES_FILE))).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.live(
    "keeps pages, last good scripts and finished checks' output, and lets go of what went",
    () =>
      Effect.gen(function* () {
        const store = yield* bucket;
        const dir = yield* dataDir;
        const old = new Date(Date.now() - 10 * 60_000);
        const page = join(dir, "pages", "ws-1", "page-1");
        yield* put(join(page, "page.json"), "{}");
        yield* put(join(page, "v1", "a.js"), "1");
        yield* put(join(page, "v1", "a.js.map"), "map");
        yield* put(join(page, "v2", "a.js"), "2");
        yield* put(join(dir, "pages", "ws-1", ".copy-abc", "a.js"), "half a copy");
        yield* put(join(dir, "profile-homes", "home-1", "profile.json"), "{}");
        yield* put(join(dir, "profile-homes", "home-1", "notes.md"), "not the profile");
        yield* put(join(dir, "project-scripts", "p-1.last-good.json"), "[]");
        yield* put(join(dir, "project-scripts", "p-1.error"), "broken");
        const log = join(dir, "local-checks", "aaaa-bbbb-run.log");
        yield* put(log, "passed");
        yield* put(join(`${log}.evidence`, "shot.png"), "png");
        yield* put(join(dir, "local-checks", "cccc-dddd-run.log"), "still running");
        yield* put(join(dir, "local-checks", "work", "checkout.log"), "a checkout's own");
        yield* Effect.promise(async () => {
          for (const path of [log, join(`${log}.evidence`, "shot.png")])
            await utimes(path, old, old);
        });
        const all = [
          "local-checks/aaaa-bbbb-run.log",
          "local-checks/aaaa-bbbb-run.log.evidence/shot.png",
          "pages/ws-1/page-1/page.json",
          "pages/ws-1/page-1/v1/a.js",
          "pages/ws-1/page-1/v1/a.js.map",
          "pages/ws-1/page-1/v2/a.js",
          "profile-homes/home-1/profile.json",
          "project-scripts/p-1.error",
          "project-scripts/p-1.last-good.json",
        ];
        const kept = () => [...store.objects.keys()].toSorted();
        yield* withStore(dir, { url: store.url }, (objects) =>
          Effect.gen(function* () {
            yield* objects.sweep;
            expect(kept()).toEqual(all);
          }),
        );

        const fresh = yield* dataDir;
        yield* withStore(fresh, { url: store.url }, () =>
          Effect.promise(async () => {
            for (const key of all)
              expect(await readFile(join(fresh, key))).toEqual(store.objects.get(key));
          }),
        );

        yield* withStore(dir, { url: store.url }, (objects) =>
          Effect.gen(function* () {
            yield* Effect.promise(async () => {
              await rm(join(page, "v1"), { recursive: true });
              await rm(join(dir, "project-scripts", "p-1.error"));
              await rm(log);
              await rm(`${log}.evidence`, { recursive: true });
            });
            yield* objects.sweep;
            expect(kept()).toEqual([
              "pages/ws-1/page-1/page.json",
              "pages/ws-1/page-1/v2/a.js",
              "profile-homes/home-1/profile.json",
              "project-scripts/p-1.last-good.json",
            ]);
            // A whole folder that is missing is a lost disk, not a person's delete.
            yield* Effect.promise(() => rm(join(dir, "pages"), { recursive: true }));
            yield* objects.sweep;
            expect(kept()).toHaveLength(4);
            yield* put(join(dir, "pages", "ws-1", "page-2", "page.json"), "{}");
            yield* objects.sweep;
            expect(kept()).toEqual([
              "pages/ws-1/page-2/page.json",
              "profile-homes/home-1/profile.json",
              "project-scripts/p-1.last-good.json",
            ]);
          }),
        );
      }).pipe(Effect.scoped),
  );
});
