import { describe, expect, it } from "@effect/vitest";
import { ThreadId, type AgentEvent, type AgentUnavailable } from "@gram/contracts";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { GatewayKeyProvider } from "../gateway.ts";
import type { AgentSession } from "../host.ts";
import { CodexServersLive } from "./servers.ts";
import { CodexHost, CodexHostLayer } from "./session.ts";

type Logged = {
  readonly answered?: number;
  readonly result?: { readonly decision?: unknown };
  readonly interrupted?: { readonly threadId: string; readonly turnId: string };
};

const withSession = (
  body: (run: {
    readonly session: AgentSession;
    readonly events: ReadonlyArray<AgentEvent>;
    readonly log: () => ReadonlyArray<Logged>;
    readonly until: (what: string, done: () => boolean) => Effect.Effect<void>;
  }) => Effect.Effect<void, unknown, Scope.Scope>,
): Effect.Effect<void, unknown> =>
  Effect.gen(function* () {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "gram-codex-helpers-")));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => rmSync(root, { recursive: true, force: true })),
    );
    const binary = join(root, "codex");
    const shell = join(root, "shell");
    const logPath = join(root, "log.jsonl");
    const fixture = new URL("../../fixtures/codex-helpers.cjs", import.meta.url);
    writeFileSync(binary, `#!${process.execPath}\n${readFileSync(fixture, "utf8")}`);
    const env = {
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: root,
      CODEX_HOME: root,
      GRAM_HELPER_LOG: logPath,
    };
    writeFileSync(
      shell,
      `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(
        `\0__SB_PROBE__\0${binary}\n\0__SB_ENV__\0${Object.entries(env)
          .map(([k, v]) => `${k}=${v}\0`)
          .join("")}`,
      )});`,
    );
    chmodSync(binary, 0o755);
    chmodSync(shell, 0o755);
    const layer = CodexHostLayer().pipe(
      Layer.provide(CodexServersLive({ binaryPath: binary, shell, startupTimeoutMs: 5000 })),
      Layer.provide(
        Layer.succeed(GatewayKeyProvider)({
          credentials: (): Effect.Effect<never, AgentUnavailable> => Effect.die("no profile here"),
        }),
      ),
    );
    yield* Effect.gen(function* () {
      const session = yield* (yield* CodexHost).open({
        threadId: ThreadId.make("invented"),
        cwd: "/repo",
      });
      const events: Array<AgentEvent> = [];
      yield* Effect.forkScoped(
        Stream.runForEach(session.events, (event) => Effect.sync(() => void events.push(event))),
      );
      yield* session.send({ text: "go" });
      yield* body({
        session,
        events,
        log: () =>
          existsSync(logPath)
            ? readFileSync(logPath, "utf8")
                .split("\n")
                .filter(Boolean)
                .map((line) => JSON.parse(line) as Logged)
            : [],
        until: (what, done) =>
          Effect.gen(function* () {
            for (let waited = 0; waited < 8000; waited += 20) {
              if (done()) return;
              yield* Effect.sleep("20 millis");
            }
            yield* Effect.die(new Error(`never ${what}: ${JSON.stringify(events)}`));
          }),
      });
    }).pipe(Effect.scoped, Effect.provide(layer));
  }).pipe(Effect.scoped);

const requests = (events: ReadonlyArray<AgentEvent>) =>
  events.flatMap((event) => (event.type === "request" ? [event.request] : []));
const tasks = (events: ReadonlyArray<AgentEvent>) =>
  events
    .flatMap((event) => (event.type === "backgroundTasks" ? [event.tasks] : []))
    .at(-1)
    ?.map((task) => [task.kind, task.description]);
const statuses = (events: ReadonlyArray<AgentEvent>) =>
  events.flatMap((event) => (event.type === "status" ? [event.status] : []));

// The real `CodexServersLive` over a child's stdio, since that is what finds whose helper asks.
describe.skipIf(process.platform === "win32")("Codex's own helper agents", () => {
  it.live("ask through the thread that started them, however deep, and stay out of its text", () =>
    withSession(({ session, events, log, until }) =>
      Effect.gen(function* () {
        yield* until("two cards", () => requests(events).length === 2);
        const [edit, push] = requests(events);
        expect(edit).toMatchObject({ toolName: "Edit", input: { file_path: "/repo/kid.txt" } });
        expect(push).toMatchObject({ toolName: "Bash", input: { command: "git push" } });
        yield* until("the turn's end", () => events.some((event) => event.type === "turnEnd"));
        expect(statuses(events).at(-1)).toBe("awaitingApproval");
        expect(tasks(events)).toEqual([
          ["subagent", "tests"],
          ["subagent", "deeper"],
        ]);

        yield* session.respond(edit!.id, { kind: "approval", decision: "allow", scope: "once" });
        yield* until("one helper left", () => tasks(events)?.length === 1);
        expect(statuses(events).at(-1)).toBe("awaitingApproval");
        yield* session.respond(push!.id, { kind: "approval", decision: "deny", scope: "once" });
        yield* until("no helper left", () => tasks(events)?.length === 0);
        expect(statuses(events).at(-1)).toBe("idle");

        const answers = new Map(log().map((line) => [line.answered, line.result?.decision]));
        expect(answers.get(101)).toBe("accept");
        expect(answers.get(102)).toMatch(/cancel|decline/);
        // A thread nobody here started still gets no.
        expect(answers.get(103)).toBe("cancel");
        expect(JSON.stringify(events)).not.toContain("KID-TEXT");
      }),
    ),
  );

  it.live("stop with the thread, also once its own turn has ended", () =>
    withSession(({ session, events, log, until }) =>
      Effect.gen(function* () {
        yield* until("two helpers", () => tasks(events)?.length === 2);
        yield* session.interrupt;
        expect(log().flatMap((line) => line.interrupted ?? [])).toEqual([
          { threadId: "kid", turnId: "turn-kid" },
          { threadId: "grandkid", turnId: "turn-grandkid" },
        ]);
      }),
    ),
  );
});
