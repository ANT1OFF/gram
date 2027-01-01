import { describe, expect, it } from "@effect/vitest";
import type { AgentEvent, RequestAnswer, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { OpenSessionOptions } from "../host.ts";
import type { OpenCodeHostConfig } from "./session.ts";
import { hostWith, standIn } from "./stand-in.ts";

const THREAD = "thr_1" as ThreadId;
const MCP = { url: "http://127.0.0.1:1/mcp", headers: {} };
const HOOKED = { outwardGate: "all", gateConnectors: true } as const;

const opened = (
  options: Partial<OpenSessionOptions> = {},
  config: Partial<OpenCodeHostConfig> = {},
  prepare: (stand: ReturnType<typeof standIn>) => void = () => undefined,
) =>
  Effect.gen(function* () {
    const stand = standIn();
    stand.servers.push(
      { name: "gram", status: "connected" },
      { name: "mail", status: "connected" },
    );
    prepare(stand);
    const host = yield* hostWith(stand, config);
    const session = yield* host.open({ threadId: THREAD, cwd: "/w", ...options });
    const seen: Array<AgentEvent> = [];
    yield* session.events.pipe(
      Stream.runForEach((event) => Effect.sync(() => seen.push(event))),
      Effect.forkScoped,
    );
    const ask = (id: string, action: string, resources: ReadonlyArray<string>, more: object = {}) =>
      stand.emit({
        type: "permission.asked",
        data: { id, sessionID: "ses_1", action, resources, ...more },
      });
    const cards = () => seen.flatMap((event) => (event.type === "request" ? [event.request] : []));
    const replies = () => stand.calls.filter(([name]) => name === "reply");
    return { stand, host, session, seen, ask, cards, replies };
  });

const settle = Effect.sleep("20 millis");
const allow = (scope: "once" | "session" | "always"): RequestAnswer => ({
  kind: "approval",
  decision: "allow",
  scope,
});

const commandNames = (seen: ReadonlyArray<AgentEvent>) =>
  seen.flatMap((e) => (e.type === "identity" ? e.commands.map(({ name }) => name) : []));

const talk = (prefix: string) =>
  ["user", "assistant", "idle", "user", "assistant", "idle"].map((type, at) => ({
    id: `${prefix}${at}`,
    type,
  }));

describe("a gated OpenCode session", () => {
  const push = { id: "s1", action: "shell", resource: "git push *" };
  const harmless = { id: "s2", action: "shell", resource: "npm test *" };

  it.live("shows a connector's call by the name and input a decision reads", () =>
    Effect.gen(function* () {
      const t = yield* opened({ ...HOOKED, permissionMode: "bypassPermissions", mcp: MCP });
      t.ask("p1", "mail_send", ["*"], { metadata: { input: { to: "a@example.test" } } });
      t.ask("p2", "gram_set_title", ["*"]);
      t.ask("p3", "edit", ["a.ts"]);
      yield* settle;
      expect(t.cards()).toMatchObject([
        { toolName: "mcp__mail__send", input: { to: "a@example.test" }, scopes: ["once"] },
      ]);
      expect(t.replies()).toEqual([
        ["reply", "ses_1", "p2", "once"],
        ["reply", "ses_1", "p3", "once"],
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("says every command of a subagent's line on its card, each on its own", () =>
    Effect.gen(function* () {
      const t = yield* opened({ ...HOOKED, permissionMode: "bypassPermissions" });
      t.ask("p1", "shell", ["echo hi", "git push"], { sessionID: "ses_child" });
      yield* settle;
      expect(t.cards()).toMatchObject([
        { helper: true, toolName: "Bash", input: { command: "echo hi\ngit push" } },
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("keeps an answer for the session to itself, and never saves one", () =>
    Effect.gen(function* () {
      const t = yield* opened({ ...HOOKED, permissionMode: "default" });
      const save = { save: ["npm test *"] };
      t.ask("p1", "shell", ["npm test a"], save);
      yield* settle;
      yield* t.session.respond("p1" as never, allow("always"));
      t.ask("p2", "shell", ["npm test b"], save);
      t.ask("p3", "shell", ["npm run x"], { save: ["npm run *"] });
      yield* settle;
      expect(t.replies()).toEqual([
        ["reply", "ses_1", "p1", "once"],
        ["reply", "ses_1", "p2", "once"],
      ]);
      expect(t.cards().map(({ id }) => id)).toEqual(["p1", "p3"]);
    }).pipe(Effect.scoped),
  );

  it.live("never saves an answer that would let another session past its gate", () =>
    Effect.gen(function* () {
      const t = yield* opened({ permissionMode: "default" });
      t.ask("p1", "shell", ["git push"], { save: ["git push *"] });
      t.ask("p2", "mail_send", ["*"], { save: ["*"] });
      t.ask("p3", "shell", ["gh pr comment 1"], { save: ["gh pr comment *"] });
      t.ask("p4", "shell", ["npm test a"], { save: ["npm test *"] });
      yield* settle;
      for (const id of ["p1", "p2", "p3", "p4"])
        yield* t.session.respond(id as never, allow("always"));
      t.ask("p5", "shell", ["git push -f"], { save: ["git push *"] });
      yield* settle;
      expect(t.replies().map((reply) => reply.slice(2))).toEqual([
        ["p1", "once"],
        ["p2", "once"],
        ["p3", "once"],
        ["p4", "always"],
        ["p5", "once"],
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("hands back a steer that a saved answer stops, without stopping the turn", () =>
    Effect.gen(function* () {
      const t = yield* opened(HOOKED);
      t.stand.saved.push(push);
      for (const interrupt of [true, false]) {
        const exit = yield* Effect.exit(t.session.steer({ text: "also" }, { interrupt }));
        expect(exit._tag).toBe("Failure");
      }
      expect(t.stand.calls.some(([name]) => name === "interrupt" || name === "prompt")).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.live("won't turn on a server its list leaves out, even one the user keeps off", () =>
    Effect.gen(function* () {
      const t = yield* opened({ mcpAllowlist: ["docs"] }, {}, (stand) => {
        stand.servers.splice(0, Infinity, { name: "mail", status: "disabled" });
      });
      const connectors = t.session.connectors!;
      expect(yield* connectors.status).toMatchObject([
        { name: "mail", toggleUnavailable: expect.any(String) },
      ]);
      yield* Effect.flip(connectors.setEnabled("mail", true));
      yield* Effect.flip(connectors.reconnect("mail"));
      expect(t.stand.calls.some(([name]) => name === "connectMcp")).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.live("refuses with a reason, so the turn goes on", () =>
    Effect.gen(function* () {
      const t = yield* opened(HOOKED);
      yield* t.session.respond("p1" as never, {
        kind: "approval",
        decision: "deny",
        scope: "once",
      });
      expect(t.replies()[0]).toMatchObject(["reply", "ses_1", "p1", "reject", expect.any(String)]);
    }).pipe(Effect.scoped),
  );

  it.live("won't open, or send, past an answer the user saved in OpenCode", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(
        opened(HOOKED, {}, (stand) => void stand.saved.push(push, harmless)),
      );
      expect(refused.message).toContain("git push *");
      expect(refused.message).not.toContain("npm test");

      const t = yield* opened(HOOKED);
      t.stand.saved.push(push);
      yield* t.session.send({ text: "go" });
      yield* settle;
      expect(t.stand.calls.some(([name]) => name === "prompt")).toBe(false);
      expect(t.seen.find(({ type }) => type === "turnEnd")).toMatchObject({ reason: "error" });
    }).pipe(Effect.scoped),
  );

  it.live("removes a saved answer on a machine that only holds threads", () =>
    Effect.gen(function* () {
      const t = yield* opened(
        HOOKED,
        { machineHolds: true },
        (stand) => void stand.saved.push(push, harmless),
      );
      expect(t.stand.saved).toEqual([harmless]);
    }).pipe(Effect.scoped),
  );

  it.live("logs a push before it may run, and says so when a saved answer hides one", () =>
    Effect.gen(function* () {
      const file = join(mkdtempSync(join(tmpdir(), "gram-oc-")), "log.jsonl");
      const lines = () =>
        readFileSync(file, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as object);
      const t = yield* opened({ outwardLog: file, permissionMode: "bypassPermissions" });
      t.ask("p1", "shell", ["git push origin feat"]);
      yield* settle;
      expect(t.replies()).toHaveLength(1);
      expect(lines()).toMatchObject([
        { kind: "opened", agent: "opencode", logs: true },
        { kind: "started", steps: [{ doing: "push", branch: "feat" }] },
      ]);
      t.stand.saved.push(push);
      yield* t.session.send({ text: "go" });
      expect(lines().at(-1)).toMatchObject({ kind: "opened", logs: false });
    }).pipe(Effect.scoped),
  );
});

const unread = (stand: ReturnType<typeof standIn>) => void stand.failing.add("savedPermissions");

describe("an OpenCode session's messages", () => {
  it.live("carry pictures with them and name other files by path", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "gram-oc-"));
      const image = join(dir, "a.png");
      const archive = join(dir, "b.zip");
      writeFileSync(image, "x");
      writeFileSync(archive, "x");
      const t = yield* opened();
      yield* t.session.send({
        text: "look",
        attachments: [
          { path: image, name: "a.png", mediaType: "image/png" },
          { path: archive, mediaType: "application/zip" },
          { path: join(dir, "gone.png"), mediaType: "image/png" },
        ],
      });
      expect(t.stand.calls.at(-1)).toEqual([
        "prompt",
        "ses_1",
        `look\n\n(Attached: ${archive}, ${join(dir, "gone.png")})`,
        { files: [{ uri: pathToFileURL(image).href, name: "a.png" }] },
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("run its commands, and none that could run unseen where commands have to be seen", () =>
    Effect.gen(function* () {
      const plain = yield* opened();
      const gated = yield* opened(HOOKED);
      yield* settle;
      expect(commandNames(plain.seen)).toEqual(["review", "ship", "compact"]);
      expect(commandNames(gated.seen)).toEqual(["compact"]);
      yield* gated.session.send({ text: "/review the last commit" });
      yield* gated.session.send({ text: "/compact" });
      yield* gated.session.send({ text: "/ship it" });
      expect(gated.stand.calls.slice(-3)).toEqual([
        ["prompt", "ses_1", "/review the last commit"],
        ["compact", "ses_1"],
        ["prompt", "ses_1", "/ship it"],
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("run in full where only a log watches, which then says it can't see everything", () =>
    Effect.gen(function* () {
      const file = join(mkdtempSync(join(tmpdir(), "gram-oc-")), "log.jsonl");
      const logs = () => readFileSync(file, "utf8").trim().split("\n").at(-1);
      const t = yield* opened({ outwardLog: file });
      yield* settle;
      expect(commandNames(t.seen)).toEqual(["review", "ship", "compact"]);
      expect(logs()).toContain('"logs":true');
      yield* t.session.send({ text: "/ship it" });
      expect(t.stand.calls.at(-1)).toEqual(["command", "ses_1", "ship", "it", {}]);
      expect(logs()).toContain('"logs":false');
    }).pipe(Effect.scoped),
  );

  it.live("are taken where saved answers can't be read, unless a person has to be asked", () =>
    Effect.gen(function* () {
      const file = join(mkdtempSync(join(tmpdir(), "gram-oc-")), "log.jsonl");
      const t = yield* opened({ outwardLog: file }, {}, unread);
      yield* t.session.send({ text: "go" });
      expect(t.stand.calls.at(-1)).toEqual(["prompt", "ses_1", "go"]);
      expect(readFileSync(file, "utf8")).toContain('"logs":false');
      yield* Effect.flip(opened(HOOKED, {}, unread));
    }).pipe(Effect.scoped),
  );

  it.live("run at the chosen effort", () =>
    Effect.gen(function* () {
      const t = yield* opened();
      yield* t.session.setModel({ agent: "opencode", model: "openai/gpt-5", variant: "high" });
      const ref = { providerID: "openai", id: "gpt-5", variant: "high" };
      expect(t.stand.calls.at(-1)).toEqual(["setModel", "ses_1", ref]);
    }).pipe(Effect.scoped),
  );
});

describe("an OpenCode session's questions", () => {
  const form = {
    id: "frm_1",
    sessionID: "ses_1",
    metadata: { kind: "question", tool: { id: "call_1" } },
    fields: [
      {
        key: "q0",
        title: "Colour",
        description: "Which colour?",
        type: "string",
        options: [{ value: "r", label: "Red", description: "warm" }],
      },
      { key: "q1", description: "Which sizes?", type: "multiselect", options: [] },
    ],
  };

  it.live("become a card, and its answers go back to the form", () =>
    Effect.gen(function* () {
      const t = yield* opened();
      t.stand.emit({ type: "form.created", data: { form } });
      yield* settle;
      expect(t.cards()).toMatchObject([
        {
          kind: "question",
          toolUseId: "call_1",
          questions: [
            { question: "Which colour?", header: "Colour", multiSelect: false },
            { question: "Which sizes?", multiSelect: true },
          ],
        },
      ]);
      const answer = (answers: Record<string, ReadonlyArray<string>>) =>
        t.session.respond("frm_1" as never, { kind: "question", answers });
      yield* answer({ "Which colour?": ["Red"], "Which sizes?": ["S", "own words"] });
      expect(t.stand.calls.at(-1)).toEqual([
        "answerForm",
        "ses_1",
        "frm_1",
        { q0: "r", q1: ["S", "own words"] },
      ]);
      yield* answer({});
      expect(t.stand.calls.at(-1)).toEqual(["cancelForm", "ses_1", "frm_1"]);
      t.stand.emit({ type: "form.replied", data: { id: "frm_1", sessionID: "ses_1" } });
      yield* settle;
      expect(t.seen.some((e) => e.type === "requestResolved" && e.requestId === "frm_1")).toBe(
        true,
      );
    }).pipe(Effect.scoped),
  );

  it.live("that Gram can't draw are declined aloud", () =>
    Effect.gen(function* () {
      const t = yield* opened();
      t.stand.emit({ type: "form.created", data: { form: { ...form, metadata: {} } } });
      yield* settle;
      expect(t.cards()).toEqual([]);
      expect(t.stand.calls.at(-1)).toEqual(["cancelForm", "ses_1", "frm_1"]);
      expect(t.seen.some(({ type }) => type === "notice")).toBe(true);
    }).pipe(Effect.scoped),
  );
});

const withHistory = (stand: ReturnType<typeof standIn>) => {
  stand.history.set("ses_old", talk("m"));
  stand.history.set("ses_fork", talk("f"));
};

const from = (options: Partial<OpenSessionOptions>) => opened(options, {}, withHistory);

it.live("learns the model's window at the first step, when OpenCode didn't know it before", () =>
  Effect.gen(function* () {
    const t = yield* opened({}, {}, (stand) => void (stand.room.known = false));
    yield* settle;
    const step = (type: string, more: object = {}) =>
      t.stand.emit({ type, data: { sessionID: "ses_1", assistantMessageID: "m1", ...more } });
    t.stand.room.known = true;
    step("session.execution.started");
    step("session.step.started");
    yield* settle;
    const cache = { read: 0, write: 0 };
    const tokens = { input: 10, output: 1, reasoning: 0, cache };
    step("session.step.ended", { tokens });
    step("session.usage.updated", { tokens, cost: 0 });
    step("session.execution.succeeded");
    yield* settle;
    expect(t.seen.find(({ type }) => type === "usage")).toMatchObject({ contextWindow: 200_000 });
  }).pipe(Effect.scoped),
);

describe("going back and branching in OpenCode", () => {
  it.live("drops what came after the message, in place or in a fork", () =>
    Effect.gen(function* () {
      const back = yield* from({ resumeId: "ses_old", resumeAt: "m1" });
      expect(back.stand.calls).toContainEqual(["revert", "ses_old", "m3"]);
      const last = yield* from({ resumeId: "ses_old", resumeAt: "m4" });
      expect(last.stand.calls.some(([name]) => name === "revert")).toBe(false);
      const fork = yield* from({ resumeId: "ses_old", resumeAt: "m1", fork: true });
      expect(fork.stand.calls).toContainEqual(["fork", "ses_old", "m3"]);
      expect(fork.stand.calls.some(([name]) => name === "revert")).toBe(false);
      yield* settle;
      expect(fork.seen[0]).toMatchObject({ type: "identity", agentSessionId: "ses_fork" });
    }).pipe(Effect.scoped),
  );

  it.live("drops nothing when a saved answer then stops the session from opening", () =>
    Effect.gen(function* () {
      const stand = standIn();
      withHistory(stand);
      stand.saved.push({ id: "s1", action: "shell", resource: "git push *" });
      const host = yield* hostWith(stand);
      yield* Effect.flip(
        host.open({ threadId: THREAD, cwd: "/w", ...HOOKED, resumeId: "ses_old", resumeAt: "m1" }),
      );
      expect(stand.calls.some(([name]) => name === "revert")).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.live("deletes a session of the folder asked about, and no other", () =>
    Effect.gen(function* () {
      const stand = standIn();
      stand.directory.of = "/w";
      const host = yield* hostWith(stand);
      const remove = (cwd: string) => host.deleteSession!({ cwd, agentSessionId: "ses_old" });
      expect((yield* Effect.flip(remove("/elsewhere")))._tag).toBe("NotFound");
      expect(stand.calls.some(([name]) => name === "deleteSession")).toBe(false);
      yield* remove("/w");
      expect(stand.calls.at(-1)).toEqual(["deleteSession", "ses_old"]);
    }).pipe(Effect.scoped),
  );

  it.live("finds a message heard before a fork, whose copy has another id", () =>
    Effect.gen(function* () {
      const t = yield* from({ resumeId: "ses_fork", resumeAt: "m1" });
      expect(t.stand.calls).toContainEqual(["revert", "ses_fork", "f3"]);
      const gone = yield* Effect.flip(from({ resumeId: "ses_old", resumeAt: "nope" }));
      expect(gone.message).toContain("message nope not found");
      const cut = yield* Effect.flip(
        opened({ resumeId: "ses_fork", resumeAt: "m1" }, {}, (stand) => {
          withHistory(stand);
          stand.history.delete("ses_old");
        }),
      );
      expect(cut.message).toContain("message m1 not found");
    }).pipe(Effect.scoped),
  );

  it.live("says when the conversation is older than what the thread heard", () =>
    Effect.gen(function* () {
      expect(
        (yield* from({ resumeId: "ses_old", lastHeard: ["m4"] })).session.behind,
      ).toBeUndefined();
      expect(
        (yield* from({ resumeId: "ses_fork", lastHeard: ["m4"] })).session.behind,
      ).toBeUndefined();
      expect((yield* from({ resumeId: "ses_old", lastHeard: ["later"] })).session.behind).toBe(
        true,
      );
    }).pipe(Effect.scoped),
  );

  it.live("opens a side chat that can only read, with none of the user's servers", () =>
    Effect.gen(function* () {
      const t = yield* from({ resumeId: "ses_old", fork: true, readOnly: true, mcp: MCP });
      const rules = t.stand.calls.find(([name]) => name === "setPermissions")?.[2];
      expect(rules).toContainEqual({ action: "*", resource: "*", effect: "deny" });
      const config = t.stand.started.at(-1)?.env["OPENCODE_CONFIG_CONTENT"] ?? "{}";
      expect(JSON.parse(config)).toMatchObject({ mcp: { servers: { docs: { disabled: true } } } });
      expect(config).not.toContain("127.0.0.1:1/mcp");
    }).pipe(Effect.scoped),
  );
});

describe("OpenCode's MCP servers and subagents in a session", () => {
  it.live("are listed, and turned on and off", () =>
    Effect.gen(function* () {
      const t = yield* opened(
        { mcp: MCP, mcpDenylist: ["docs"] },
        {},
        (stand) => void stand.servers.push({ name: "docs", status: "disabled" }),
      );
      const connectors = t.session.connectors!;
      expect(yield* connectors.status).toMatchObject([
        { name: "gram", status: "connected", builtIn: true },
        { name: "mail", status: "connected" },
        { name: "docs", status: "disabled", toggleUnavailable: expect.any(String) },
      ]);
      yield* connectors.setEnabled("mail", false);
      expect(t.stand.calls.at(-1)).toEqual(["disconnectMcp", "/w", "mail"]);
      yield* Effect.flip(connectors.setEnabled("docs", true));
      yield* Effect.flip(connectors.setEnabled("gram", false));
    }).pipe(Effect.scoped),
  );

  it.live("can be stopped one at a time", () =>
    Effect.gen(function* () {
      const t = yield* opened();
      const child = { sessionID: "ses_child", parentID: "ses_1", title: "tests" };
      t.stand.emit({ type: "session.created", data: child });
      expect(yield* t.session.stopTask!("ses_child")).toBe(true);
      expect(t.stand.calls.at(-1)).toEqual(["interrupt", "ses_child"]);
      expect(yield* t.session.stopTask!("ses_other")).toBe(false);
      expect(yield* t.session.stopBackgroundTasks!).toBe(1);
    }).pipe(Effect.scoped),
  );
});
