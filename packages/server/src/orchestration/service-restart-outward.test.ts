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
import { UNSEEN_OUTWARD } from "./cut-outward.ts";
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
const output = (id: string, text = "ok"): AgentEvent =>
  chunk({ type: "tool-output-available", toolCallId: id, output: text });

/**
 * Run 1: a worker whose brief turn does `work` and is still open as Gram stops, with Resume
 * workers on restart on. Answers the worker and the time its tools ran at.
 */
const cutWhile = (
  world: World,
  work: ReadonlyArray<AgentEvent>,
  before?: (session: FakeSession) => void,
) =>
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
      before?.(cut.session);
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
        ...shell("push", `git push origin HEAD:feat/mail`),
        output("push"),
        ...shell("pr", `gh pr create --title "Mail trigger" --body "x"`),
      ]);
      // The record keeps no more of a command line than its program, subcommand and branch.
      const kept = fs.readFileSync(nodePath.join(world.dir, "outward-turns.json"), "utf8");
      expect(kept).not.toContain("Mail trigger");
      expect(kept).not.toContain("origin");
      yield* offerGit(world, worker, { head: `3f2a1c0${"0".repeat(33)}`, headOnRemote: true });

      const text = yield* continuation(world, worker);
      expect(text).toContain(
        `In the cut-off turn, Gram saw: pushed feat/mail (went through). \`gh pr create\` started at ${clockText(at)} with no result: look at GitHub before repeating it. Your checkout's HEAD is 3f2a1c0, which the remote has. ${UNSEEN_OUTWARD} Continue where you left off.`,
      );
      expect(text).not.toContain(GENERIC);
    }),
  );

  it.effect("says what Gram saw none of, and that it can't see every outward action", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      // `gh api` reaches GitHub by a route Gram doesn't name.
      const { worker } = yield* cutWhile(world, [
        ...shell("api", "gh api repos/o/r/issues/1/comments -f body=hi"),
        output("api"),
      ]);

      const text = yield* continuation(world, worker);
      expect(text).toContain(
        `Gram saw no push, pull request or reply in the cut-off turn. ${UNSEEN_OUTWARD}`,
      );
      expect(text).not.toMatch(/nothing (else )?outward ran/i);
      expect(text).not.toContain(GENERIC);
    }),
  );

  it.effect("never says a push went through when the harness moved it to the background", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      // Claude Code answers a slow command with this once it moves it to the background, not an
      // error; the restart then killed that shell.
      const { worker, at } = yield* cutWhile(world, [
        ...shell("push", "git push origin feat/mail"),
        output("push", "Command was moved to the background after 120s"),
      ]);

      const text = yield* continuation(world, worker);
      expect(text).toContain(
        `In the cut-off turn, Gram saw: \`git push\` to feat/mail started at ${clockText(at)}; result unknown: look at GitHub before repeating it.`,
      );
      expect(text).not.toContain("went through");
    }),
  );

  it.effect(
    "claims no merge for `gh pr merge`, a request for `--auto`, nothing for a dry run",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const { worker, at } = yield* cutWhile(world, [
          ...shell("auto", "gh pr merge 5 --auto --squash"),
          output("auto"),
          ...shell("merge", "gh pr merge 6 --squash"),
          output("merge"),
          ...shell("dry", "git push --dry-run origin feat/mail"),
          output("dry"),
          ...shell("n", "git push -n"),
          output("n"),
          ...shell("pr", "gh pr create --dry-run --fill"),
          output("pr"),
        ]);

        const text = yield* continuation(world, worker);
        const time = clockText(at);
        expect(text).toContain(
          `In the cut-off turn, Gram saw: asked GitHub to merge a pull request when it is ready (\`gh pr merge --auto\`) (went through). \`gh pr merge\` exited without error (it may only have queued the merge): check the PR before repeating it. \`git push\` to feat/mail started at ${time}; result unknown: look at GitHub before repeating it. \`git push\` started at ${time}; result unknown: look at GitHub before repeating it. \`gh pr create\` started at ${time}; result unknown: look at GitHub before repeating it.`,
        );
        expect(text).not.toMatch(/merged a pull request|pushed|opened a pull request/);
      }),
  );

  it.effect("never says a piped push went through, nor names a branch the line didn't", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const { worker, at } = yield* cutWhile(world, [
        ...shell("push", "git push 2>&1 | tail -3"),
        output("push"),
      ]);

      const text = yield* continuation(world, worker);
      expect(text).toContain(
        `In the cut-off turn, Gram saw: \`git push\` started at ${clockText(at)}; result unknown: look at GitHub before repeating it.`,
      );
      expect(text).not.toContain("went through");
      expect(text).not.toContain(String(worker.checkout.branch));
    }),
  );

  it.effect("names a push its session logged before running it, though nothing streamed", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      // Gram stops between the hook letting the push run and its first chunk reaching the server.
      const { worker } = yield* cutWhile(world, [], (session) =>
        session.outwardStarting("toolu_push", "Bash", { command: "git push origin feat/mail" }),
      );

      const text = yield* continuation(world, worker);
      expect(text).toMatch(
        /In the cut-off turn, Gram saw: `git push` to feat\/mail started at \d\d:\d\d with no result: look at GitHub before repeating it\./,
      );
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
        expect(text).not.toContain("Gram saw");
      }),
  );

  it.effect("falls back to asking it to check when the record is gone", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const { worker } = yield* cutWhile(world, [...shell("ls", "ls -la"), output("ls")]);
      fs.rmSync(nodePath.join(world.dir, "outward-turns.json"));

      const text = yield* continuation(world, worker);
      expect(text).toContain(GENERIC);
      expect(text).not.toContain("Gram saw");
    }),
  );
});
