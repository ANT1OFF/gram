// Orchestration service: what a worker's continuation after a restart says its cut-off turn did
// outwardly, through the real boot, from the record its first run kept.
import { describe, expect, it } from "@effect/vitest";
import type { AgentEvent, GramUIMessageChunk, MessageId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { hasGit } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import type { FakeSession } from "../runtime/fake-agent.ts";
import { clockText } from "../runtime/limit-wait.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import {
  makeWorld,
  offerGit,
  openOrchestrator,
  settle,
  spawn,
  waitSent,
  withServer,
  type World,
} from "./test-harness.ts";

const REPLY = "reply" as MessageId;
const chunk = (body: GramUIMessageChunk): AgentEvent => ({
  type: "chunk",
  messageId: REPLY,
  chunk: body,
});

/** A shell call starting, as the agent streams it. */
const shell = (id: string, command: string): ReadonlyArray<AgentEvent> => [
  chunk({ type: "tool-input-start", toolCallId: id, toolName: "Bash" }),
  chunk({ type: "tool-input-available", toolCallId: id, toolName: "Bash", input: { command } }),
];
const output = (id: string): AgentEvent =>
  chunk({ type: "tool-output-available", toolCallId: id, output: "ok" });

/**
 * Run 1: a worker whose brief turn does `work` and is still open as Gram stops, with Resume
 * workers on restart on. Answers the worker and the time its tools ran at.
 */
const cutWhile = (world: World, work: ReadonlyArray<AgentEvent>) =>
  withServer(
    world,
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.updateSettings((settings) => ({
        ...settings,
        workspaces: { continueAfterRestart: true },
      }));
      const { session } = yield* openOrchestrator(world);
      const cut = yield* spawn(session, { feature: "mail-trigger", title: "Mail trigger" });
      const at = yield* Clock.currentTimeMillis;
      yield* cut.session.emit(chunk({ type: "start", messageId: REPLY }), ...work);
      yield* settle;
      yield* (yield* ThreadRuntimes).shutdown;
      return { worker: cut.thread, at };
    }),
  );

/** Run 2: the boot after, whose continuation of the cut worker is answered with its text. */
const continuation = (world: World, worker: { readonly id: FakeSession["options"]["threadId"] }) =>
  withServer(
    world,
    Effect.gen(function* () {
      yield* settle;
      const session = yield* waitSent(worker.id, 1);
      return session.sent[0]?.text ?? "";
    }),
  );

const GENERIC = "after checking your worktree, git history and GitHub";

describe.skipIf(!hasGit)("a restart's continuation of a cut-off worker", () => {
  it.effect("names the push that went through and the PR create that got no result", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const { worker, at } = yield* cutWhile(world, [
        ...shell("push", `git push origin feat/mail:feat/mail`),
        output("push"),
        ...shell("pr", `gh pr create --title "Mail trigger" --body "x"`),
      ]);
      // The record keeps no more of a command line than its program and subcommand.
      const kept = fs.readFileSync(nodePath.join(world.dir, "outward-turns.json"), "utf8");
      expect(kept).not.toContain("Mail trigger");
      expect(kept).not.toContain("origin");
      yield* offerGit(world, worker, { head: `3f2a1c0${"0".repeat(33)}`, headOnRemote: true });

      const text = yield* continuation(world, worker);
      const branch = worker.checkout.branch;
      expect(branch).toBeDefined();
      expect(text).toContain(
        `In the cut-off turn: pushed ${branch} (went through). \`gh pr create\` started at ${clockText(at)} with no result: look at GitHub before repeating it. Nothing else outward ran. Your checkout's HEAD is 3f2a1c0, which the remote has. Continue where you left off.`,
      );
      expect(text).not.toContain(GENERIC);
    }),
  );

  it.effect("says plainly that nothing outward ran when the cut-off turn ran nothing outward", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const { worker } = yield* cutWhile(world, [...shell("ls", "ls -la"), output("ls")]);

      const text = yield* continuation(world, worker);
      expect(text).toContain("Nothing outward ran in it");
      expect(text).not.toContain(GENERIC);
    }),
  );

  it.effect(
    "falls back to asking it to check when the turn handed work to a subagent Gram can't follow",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        // The fake harness, like Codex, doesn't stream its subagents' tool calls.
        const { worker } = yield* cutWhile(world, [
          chunk({
            type: "tool-input-available",
            toolCallId: "task",
            toolName: "Task",
            input: { description: "ship it", prompt: "push and open the PR" },
          }),
        ]);

        const text = yield* continuation(world, worker);
        expect(text).toContain(GENERIC);
        expect(text).not.toContain("Nothing outward ran");
      }),
  );

  it.effect("falls back to asking it to check when the record is gone", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const { worker } = yield* cutWhile(world, [...shell("ls", "ls -la"), output("ls")]);
      fs.rmSync(nodePath.join(world.dir, "outward-turns.json"));

      const text = yield* continuation(world, worker);
      expect(text).toContain(GENERIC);
      expect(text).not.toContain("Nothing outward ran");
    }),
  );
});
