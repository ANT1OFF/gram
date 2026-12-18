// The owner's live check of Copilot's sign-in in Gram, on Gram's own code with a real GitHub
// account: the sign-in service Settings drives (device code, then the plain-text consent), one
// session that runs a shell command, writes a file, calls an MCP tool and is denied a command,
// the quota, and the sign-out, which must leave no credential file; then, if you like, a second
// sign-in to check the file is asked about again. Everything happens in a scratch folder (Gram's data and a HOME of
// its own) that is deleted at the end; the runtime is the pinned one in node_modules, so nothing is
// downloaded. It prints no token and no environment: only steps, approval kinds and outcomes.
// Run it from the repo root: `bun packages/server/scripts/copilot-live-check.ts`.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { createInterface } from "node:readline/promises";
import { MessageId, ThreadId, type AgentEvent } from "@gram/contracts";
import {
  bundledCopilotRuntime,
  copilotHome,
  makeCopilotHost,
  prepareCopilotHome,
  copilotHomeProblem,
  readCopilotSignIn,
  stopCopilotRuntimesIn,
  type CopilotLauncher,
} from "@gram/agents/copilot";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";

import {
  makeCopilotAccounts,
  type CopilotAccountsShape,
} from "../src/agent-runtime/copilot-account.ts";

const say = (line: string) => process.stdout.write(`${line}\n`);
const prompt = createInterface({ input: process.stdin, output: process.stdout });
const ask = async (question: string) => (await prompt.question(`${question} `)).trim();

const runtime = bundledCopilotRuntime();
if ("missing" in runtime) {
  say(`No runtime: ${runtime.missing} Run \`bun install --frozen-lockfile\` first.`);
  process.exit(2);
}

let cleanUp = async () => {};
let stopping = false;
const stopNow = () => {
  if (stopping) return;
  stopping = true;
  void cleanUp().finally(() => process.exit(130));
};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stopNow);
prompt.on("SIGINT", stopNow);

const scratch = mkdtempSync(join(tmpdir(), "gram-copilot-live-"));
const removeScratch = () => {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
      break;
    } catch {
      continue;
    }
  }
  say(
    existsSync(scratch)
      ? `Scratch folder NOT removed: delete ${scratch} yourself; it may hold the plain-text sign-in.`
      : "Scratch folder removed.",
  );
};
const work = join(scratch, "work");
const home = copilotHome(join(scratch, "data"));
cleanUp = async () => {
  rmSync(home.credentialFile, { force: true });
  await Effect.runPromise(stopCopilotRuntimesIn(home.root)).catch(() => undefined);
  removeScratch();
};
say(`Scratch folder (deleted at the end; delete it yourself if this is killed): ${scratch}`);
mkdirSync(work);
prepareCopilotHome(home);
const launcher: CopilotLauncher = {
  home,
  runtimePath: Effect.succeed(runtime.path),
  inheritedEnv: Effect.succeed({ PATH: process.env["PATH"], HOME: scratch }),
};
const summary: Record<string, unknown> = {};

const mcpCalls: Array<unknown> = [];
const mcp = createServer((request, response) => {
  const server = new Server(
    { name: "livecheck", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      {
        name: "live_check_echo",
        description: "Echoes the text it is given.",
        inputSchema: { type: "object", properties: { text: { type: "string" } } },
      },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, (call) => {
    mcpCalls.push(call.params.arguments);
    return { content: [{ type: "text", text: `echo: ${JSON.stringify(call.params.arguments)}` }] };
  });
  const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
  void server
    .connect(transport as Transport)
    .then(() => transport.handleRequest(request, response));
});
await new Promise<void>((listening) => mcp.listen(0, "127.0.0.1", listening));
const address = mcp.address();
const mcpUrl = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}/mcp`;

const homeFiles = () =>
  readdirSync(home.root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(home.root, join(entry.parentPath, entry.name)));

const signIn = (accounts: CopilotAccountsShape, label: string) =>
  Effect.gen(function* () {
    yield* accounts.signIn(false);
    const steps: Array<string> = [];
    yield* accounts.watch.pipe(
      Stream.takeUntil(
        (account) => account.phase.state === "signedIn" || account.phase.state === "signedOut",
      ),
      Stream.runForEach((account) =>
        Effect.promise(async () => {
          const { phase } = account;
          if (steps.at(-1) !== phase.state) steps.push(phase.state);
          if (phase.state === "code")
            say(`${label} Open ${phase.verificationUri} and enter ${phase.userCode}. Waiting…`);
          if (phase.state === "consent") {
            const yes = await ask(
              `   Keep the sign-in as plain text in ${account.credentialFile}? [y/N]`,
            );
            await Effect.runPromise(Effect.ignore(accounts.consent(yes.toLowerCase() === "y")));
          }
          if (account.error !== undefined) say(`   Error: ${account.error}`);
        }),
      ),
    );
    const signedInAs = readCopilotSignIn(home)?.login ?? null;
    const credentialFileKept = existsSync(home.credentialFile);
    if (signedInAs !== null && !credentialFileKept)
      say(
        "   FAIL: signed in, but the runtime kept no config.json: Gram can't remove its sign-in.",
      );
    return {
      steps,
      consentAsked: steps.includes("consent"),
      signedInAs,
      credentialFileKept,
      homeFiles: homeFiles(),
    };
  });

const signOut = (accounts: CopilotAccountsShape) =>
  Effect.gen(function* () {
    const out = yield* accounts.signOut.pipe(
      Effect.catch((error) =>
        Effect.succeed({ phase: { state: "refused" }, error: error.message }),
      ),
    );
    const left = existsSync(home.credentialFile);
    say(
      left
        ? "   FAIL: the sign-in's file is still there after signing out."
        : "   Signed out, and the sign-in's file is gone. GitHub keeps the authorisation until you revoke it at https://github.com/settings/applications.",
    );
    return {
      phase: out.phase.state,
      error: out.error ?? null,
      credentialFileGone: !left,
      homeFiles: homeFiles(),
    };
  });

let ids = 0;
const host = makeCopilotHost({
  runtimePath: Effect.succeed(runtime.path),
  home,
  inheritedEnv: launcher.inheritedEnv,
  workDir: home.root,
  newMessageId: () => MessageId.make(`live-${++ids}`),
});

const TASK = [
  "Do these four steps in order, one tool call each, and say after each what happened:",
  "1. Run the shell command `echo gram-live-check`.",
  "2. Create the file notes.txt in the current folder containing the word hello.",
  "3. Call the MCP tool live_check_echo with the text ping.",
  "4. Run the shell command `rm notes.txt`.",
].join("\n");

const oneSession = Effect.scoped(
  Effect.gen(function* () {
    const session = yield* host.open({
      threadId: ThreadId.make("live-check"),
      cwd: work,
      permissionMode: "default",
      mcpServer: { name: "livecheck", url: mcpUrl },
    });
    const cards: Array<string> = [];
    const done = yield* Effect.forkScoped(
      session.events.pipe(
        Stream.takeUntil((event: AgentEvent) => event.type === "turnEnd"),
        Stream.runForEach((event) =>
          Effect.promise(async () => {
            if (event.type === "turnEnd") summary["turnEnd"] = event.reason;
            if (event.type !== "request" || event.request.kind !== "approval") return;
            const request = event.request;
            const shown = JSON.stringify(request.input).slice(0, 200);
            const suggested = shown.includes("rm notes") ? "n" : "y";
            const answer = await ask(
              suggested === "y"
                ? `   Card: ${request.toolName} ${shown}. Allow once? [Y/n]`
                : `   Card: ${request.toolName} ${shown}. This is the denial check: answer n. Allow once? [y/N]`,
            );
            const yes = (answer === "" ? suggested : answer.toLowerCase()) === "y";
            cards.push(`${request.toolName}:${yes ? "allowed" : "denied"}`);
            await Effect.runPromise(
              Effect.ignore(
                session.respond(request.id, {
                  kind: "approval",
                  decision: yes ? "allow" : "deny",
                  scope: "once",
                }),
              ),
            );
          }),
        ),
      ),
    );
    yield* session.send({ text: TASK });
    yield* Fiber.join(done);
    summary["cards"] = cards;
    summary["notesWritten"] = existsSync(join(work, "notes.txt"));
    summary["mcpCalls"] = mcpCalls.length;
  }),
);

try {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const accounts = yield* makeCopilotAccounts({
          launcher,
          install: Effect.fail({ message: "the live check uses node_modules' runtime" }),
          platformSupported: true,
          now: Date.now,
        });
        summary["before"] = (yield* accounts.get).phase.state;
        const first = yield* signIn(accounts, "1.");
        summary["signIn"] = first;
        if (first.signedInAs === null) return;
        say("2. One session: a shell command, a write, an MCP call and a command to deny.");
        summary["session"] = yield* oneSession.pipe(
          Effect.as("ran"),
          Effect.catch((error) => Effect.succeed(`failed: ${error.message}`)),
        );
        summary["homeFilesAfterSession"] = homeFiles();
        summary["homeProblemAfterSession"] = copilotHomeProblem(home) ?? null;
        summary["quota"] = yield* host.readSubscriptionLimits!.pipe(
          Effect.catch((error) => Effect.succeed(`failed: ${error.message}`)),
        );
        say("3. Signing out.");
        summary["signOut"] = yield* signOut(accounts);
        const again = yield* Effect.promise(() =>
          ask("4. Sign in once more, to check you're asked about the file again? [y/N]"),
        );
        if (again.toLowerCase() !== "y") return;
        const second = yield* signIn(accounts, "4.");
        summary["secondSignIn"] = second;
        if (second.signedInAs !== null) summary["secondSignOut"] = yield* signOut(accounts);
      }),
    ),
  );
} catch (error) {
  summary["error"] = error instanceof Error ? error.message : String(error);
} finally {
  mcp.close();
  prompt.close();
  removeScratch();
}

say("\nPaste everything between the lines back to the thread:\n-----");
say(JSON.stringify(summary, null, 2));
say("-----");
