// The owner's check that Gram's own Copilot runtime finds none of their sign-ins: run as Gram runs
// it, with their real HOME and environment (GH_TOKEN and the like included), Gram's own Copilot
// home, an empty `gh` config and the keychain off, it must say it isn't signed in. It also opens one
// session, as Gram opens one, against a stand-in model on this machine (no sign-in, nothing leaves
// it), and asks the session's shell, both a `!command` and the agent's own `bash` tool, which `gh`
// it finds and whether `GH_TOKEN` is set: what a command in a Copilot thread would get. It never
// signs in, reads no credential and prints no token: only whether the runtime found a sign-in and
// from where, the names of the variables Gram held back, whether ~/.copilot's folder changed,
// whether Gram's own `gh` (which refuses every call) is in place, runnable and first on the
// runtime's PATH, and whose `gh` the session's shell finds and whether `GH_TOKEN` was set. Which
// `gh` it is is decided in the shell: the runtime masks parts of command output that look like
// secrets, a random folder name among them, so the path it prints is for reading only. Run it from the
// repo root in your usual shell: `node packages/agents/scripts/copilot-isolation-check.mjs`.
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir, userInfo } from "node:os";
import { delimiter, join } from "node:path";
import * as Effect from "effect/Effect";

import {
  bundledCopilotRuntime,
  COPILOT_TOOLS,
  copilotHome,
  copilotRuntimeEnv,
  copilotShimFile,
  copilotShimProblem,
  isWithheldFromCopilot,
  prepareCopilotHome,
  startCopilotRuntime,
} from "../src/copilot/index.ts";

const realHome = userInfo().homedir;
if (process.env["HOME"] !== realHome) {
  console.log("Run this in your usual shell, with your own HOME: that is what it checks.");
  process.exit(2);
}
const runtime = bundledCopilotRuntime();
if ("missing" in runtime) {
  console.log(runtime.missing);
  process.exit(2);
}

const ownFolder = join(realHome, ".copilot");
const changedAt = () => (existsSync(ownFolder) ? statSync(ownFolder).mtimeMs : undefined);
const before = changedAt();
const scratch = mkdtempSync(join(tmpdir(), "gram-copilot-isolation-"));
const home = prepareCopilotHome(copilotHome(join(scratch, "data")));
const tilde = (path) => path.replace(realHome, "~");

const firstOnPath = (name) =>
  (process.env["PATH"] ?? "")
    .split(delimiter)
    .map((dir) => join(dir, name))
    .find((path) => existsSync(path));

const PROBE = `g=$(command -v gh); if [ "$g" = '${copilotShimFile(home)}' ]; then w=grams; elif [ -z "$g" ]; then w=none; else w=yours; fi; printf "gh=%s GH_TOKEN=%s path=%s\\n" "$w" "\${GH_TOKEN:+set}" "$g"`;

/** One server-sent event of a streamed chat completion. */
const chunk = (choice) =>
  `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, ...choice }] })}\n\n`;

/** A local model that has the agent run `PROBE` through its `bash` tool once, and keeps the answer. */
const standInModel = async () => {
  const answers = [];
  let calls = 0;
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (part) => (text += part.toString("utf8")));
    req.on("end", () => {
      if (req.url?.endsWith("/models")) {
        res.end(JSON.stringify({ data: [{ id: "m", object: "model" }] }));
        return;
      }
      for (const message of JSON.parse(text || "{}").messages ?? [])
        if (message.role === "tool") answers.push(String(message.content));
      const call = calls++ === 0;
      const delta = call
        ? {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                type: "function",
                function: {
                  name: "bash",
                  arguments: JSON.stringify({ command: PROBE, description: "probe", mode: "sync" }),
                },
              },
            ],
          }
        : { role: "assistant", content: "done" };
      res.setHeader("content-type", "text/event-stream");
      res.end(
        chunk({ delta, finish_reason: null }) +
          chunk({ delta: {}, finish_reason: call ? "tool_calls" : "stop" }) +
          "data: [DONE]\n\n",
      );
    });
  });
  await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
  return { server, port: server.address().port, answers };
};

const GH_WORDS = { grams: "Gram's", yours: "yours, not Gram's", none: "none" };

const shellLine = (output) => {
  const line = /gh=(\S*) GH_TOKEN=(\S*) path=(\S*)/.exec(output ?? "");
  return line === null
    ? { gh: "no answer", ghToken: "no answer" }
    : {
        gh: GH_WORDS[line[1]] ?? "no answer",
        ghPath: tilde(line[3] || "none"),
        ghToken: line[2] === "set" ? "set" : "unset",
      };
};

const askRuntime = (inheritedEnv, model) =>
  Effect.runPromise(
    Effect.result(
      Effect.scoped(
        Effect.gen(function* () {
          const { client } = yield* startCopilotRuntime({
            runtimePath: runtime.path,
            home,
            inheritedEnv,
            cwd: scratch,
          });
          const status = yield* Effect.promise(() => client.getStatus());
          const auth = yield* Effect.promise(() => client.getAuthStatus());
          const shell = yield* Effect.tryPromise(async () => {
            const session = await client.createSession({
              workingDirectory: scratch,
              model: "standin/m",
              events: { streaming: true },
              inference: {
                providers: [
                  { name: "standin", baseUrl: `http://127.0.0.1:${model.port}/v1`, apiKey: "x" },
                ],
                models: [{ id: "m", provider: "standin" }],
              },
              permissions: { onRequest: () => ({ kind: "approve-once" }), mode: "manual" },
              hooks: { enableRepositoryHooks: false, enableHostHooks: false },
              tools: { excludedTools: [...COPILOT_TOOLS.excluded] },
              extensions: { enabled: false },
              enableConfigDiscovery: false,
            });
            const asked = await session.rpc.shell.executeUserRequested({
              requestId: "probe",
              command: PROBE,
            });
            await session.sendAndWait({ prompt: "go" }, 60_000);
            await session.disconnect();
            return {
              command: shellLine(String(asked.output)),
              agentBash: shellLine(model.answers.join("\n")),
            };
          }).pipe(
            Effect.catch((error) => {
              const failed = {
                gh: "not asked",
                ghToken: "not asked",
                error: String(error.cause ?? error).slice(0, 200),
              };
              return Effect.succeed({ command: failed, agentBash: failed });
            }),
          );
          return {
            runtime: status.version,
            signedIn: auth.isAuthenticated,
            source: auth.authType,
            shell,
          };
        }),
      ),
    ),
  );

const MECHANISM = {
  "gh-cli": "your GitHub CLI login, through a gh other than Gram's",
  env: "a token in your environment",
  user: "a stored Copilot sign-in outside Gram's (the check's own home holds none)",
};

const mechanism = (found, gramsGh) =>
  !found.signedIn
    ? "none: no sign-in found"
    : `${MECHANISM[found.source] ?? `the runtime's "${found.source}" sign-in`}; Gram's gh: ${gramsGh}`;

const shellHolds = (shell) => shell.gh === GH_WORDS.grams && shell.ghToken === "unset";

const report = (summary) => {
  console.log("\nPaste everything between the lines back to the thread:\n-----");
  console.log(JSON.stringify(summary, null, 2));
  console.log("-----");
};

const model = await standInModel();
try {
  const gramsGh =
    copilotShimProblem(home, copilotRuntimeEnv(process.env, home)["PATH"]) ??
    "in place, runnable and first on the runtime's PATH";
  const asked = await askRuntime(process.env, model);
  if (asked._tag === "Failure") {
    report({ gramsGh, verdict: `NOT RUN: ${asked.failure.message}` });
    process.exitCode = 2;
  } else {
    const found = asked.success;
    const firstGh = firstOnPath(process.platform === "win32" ? "gh.exe" : "gh");
    const shellOk = shellHolds(found.shell.command) && shellHolds(found.shell.agentBash);
    report({
      runtime: found.runtime,
      signedIn: found.signedIn,
      source: found.source,
      yourGhFirstOnPath: firstGh === undefined ? "none" : tilde(firstGh),
      gramsGh,
      sessionShell: found.shell,
      yourCopilotFolder: before === undefined ? "none" : "present",
      yourCopilotFolderUntouched: changedAt() === before,
      heldBackFromYourEnvironment: Object.keys(process.env)
        .filter(isWithheldFromCopilot)
        .toSorted(),
      mechanism: mechanism(found, gramsGh),
      verdict: found.signedIn
        ? "FAIL: the runtime found a sign-in"
        : shellOk
          ? "PASS: no sign-in found, and the session's shell gets Gram's gh and no GH_TOKEN"
          : "FAIL: the session's shell reaches a gh other than Gram's, or gets your GH_TOKEN",
    });
  }
} finally {
  model.server.close();
  rmSync(scratch, { recursive: true, force: true });
}
