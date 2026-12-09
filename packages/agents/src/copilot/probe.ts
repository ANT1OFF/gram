import { MessageId, ThreadId, type AgentEvent } from "@gram/contracts";
import { CopilotClient } from "@microsoft/copilot-sdk";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, relative } from "node:path";
import { createInterface } from "node:readline/promises";

import { record, text } from "../acp/json.ts";

import { copilotLimits } from "./host.ts";
import {
  bundledCopilotRuntime,
  copilotClientOptions,
  copilotHome,
  prepareCopilotHome,
  type CopilotLaunch,
} from "./runtime.ts";
import { openCopilotSession } from "./session.ts";

const say = (line: string) => process.stdout.write(`${line}\n`);

/**
 * The owner's one live check of the Copilot harness: the pinned runtime in a scratch home, a
 * device-flow sign-in the person makes in their browser, one short session with one approval, and
 * a sign-out. It prints what each step said through a list of fields it knows hold no secret: never
 * a token, never the environment. It refuses to run in the person's real home, and gives the
 * runtime nothing of the person's environment but `PATH`.
 */

export const runCopilotProbe = async (): Promise<void> => {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (question: string) => (await prompt.question(`${question} `)).trim();

  if (process.env["HOME"] === undefined || process.env["HOME"] === userInfo().homedir) {
    say("Refusing: run this with HOME pointed at a scratch folder (see the command in the PR).");
    prompt.close();
    process.exitCode = 2;
    return;
  }
  const runtime = bundledCopilotRuntime();
  if ("missing" in runtime) {
    say(`No runtime: ${runtime.missing}`);
    prompt.close();
    process.exitCode = 2;
    return;
  }

  const scratch = mkdtempSync(join(tmpdir(), "gram-copilot-probe-"));
  const work = join(scratch, "work");
  mkdirSync(work);
  const launch: CopilotLaunch = {
    runtimePath: runtime.path,
    home: prepareCopilotHome(copilotHome(join(scratch, "data"))),
    inheritedEnv: { PATH: process.env["PATH"], HOME: scratch },
    cwd: work,
  };
  const summary: Record<string, unknown> = { scratch };
  let signedIn = false;
  say(`Scratch folder: ${scratch}`);

  const client = new CopilotClient(copilotClientOptions(launch));
  try {
    await client.start();
    const status = await client.getStatus();
    summary["runtime"] = { version: status.version, protocol: status.protocolVersion };
    say(`1. Runtime ${status.version}, protocol ${status.protocolVersion}, as a child process.`);

    const before = await client.getAuthStatus();
    summary["beforeSignIn"] = { authenticated: before.isAuthenticated, source: before.authType };
    if (before.isAuthenticated)
      throw new Error(
        `STOP: the runtime found a sign-in (${before.authType ?? "unknown"}) before you signed in, so Gram's home isn't kept apart from your own logins`,
      );
    say("2. Not signed in, as it should be: no token, gh login or keychain item reached it.");

    const flow = await deviceSignIn(client, ask);
    summary["signIn"] = flow;
    const after = await client.getAuthStatus();
    summary["afterSignIn"] = {
      authenticated: after.isAuthenticated,
      source: after.authType,
      login: after.login,
    };
    signedIn = after.isAuthenticated && after.authType === "user";
    say(
      `4. Signed in: ${after.isAuthenticated}, as ${after.login ?? "?"}, from ${after.authType ?? "?"}.`,
    );
    const homeFiles = listFiles(launch.home.root);
    summary["homeFiles"] = homeFiles;
    say(`   Files in Gram's Copilot home: ${homeFiles.join(", ")}`);

    const models = await client.listModels();
    summary["models"] = models.map((model) => ({
      id: model.id,
      efforts: model.supportedReasoningEfforts ?? [],
    }));
    say(`5. ${models.length} models: ${models.map((model) => model.id).join(", ")}`);
    const quota = await client.rpc.account.getQuota({});
    summary["quota"] = copilotLimits(quota.quotaSnapshots);
    say(`6. Quota: ${JSON.stringify(summary["quota"])}`);
  } catch (error) {
    summary["error"] = error instanceof Error ? error.message : String(error);
    say(`Failed: ${String(summary["error"])}`);
  } finally {
    await client.stop().catch(() => []);
  }

  if (summary["error"] === undefined && signedIn) summary["session"] = await oneTurn(launch, ask);

  if ((await ask("Sign out and delete the scratch folder? [Y/n]")).toLowerCase() !== "n") {
    const signOut = new CopilotClient(copilotClientOptions(launch));
    try {
      await signOut.start();
      summary["signedOut"] = await signOut.rpc.account.logoutCurrent();
    } catch (error) {
      summary["signedOut"] = `failed: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      await signOut.stop().catch(() => []);
    }
    rmSync(scratch, { recursive: true, force: true });
    say(
      "Signed out and deleted. GitHub still lists the authorization under Settings → Applications.",
    );
  }
  prompt.close();
  say("\nPaste everything between the lines back to the thread:\n-----");
  say(JSON.stringify(summary, null, 2));
  say("-----");
};

type Ask = (question: string) => Promise<string>;

interface WireConnection {
  sendRequest(method: string, params: unknown): Promise<unknown>;
}

const privateConnection = (client: CopilotClient): WireConnection => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the SDK 2.0 keeps device sign-in on its internal RPC, reached only through its own connection; the verdict asks for it public
  const connection = (client as unknown as { readonly connection?: WireConnection }).connection;
  if (connection === undefined) throw new Error("the SDK has no connection to sign in through");
  return connection;
};

const deviceSignIn = async (client: CopilotClient, ask: Ask) => {
  const rpc = privateConnection(client);
  const begun = record(
    await rpc.sendRequest("account.deviceCodeLogin.begin", { host: "https://github.com" }),
  );
  const flowId = text(begun["flowId"]);
  if (flowId === undefined) throw new Error("the runtime started no sign-in");
  const steps: Array<string> = [];
  let step = record(begun["step"]);
  for (let round = 0; round < 4; round++) {
    const kind = text(step["kind"]) ?? "?";
    const status = text(record(step["result"])["status"]);
    steps.push(kind === "completed" ? `completed:${status ?? "?"}` : kind);
    if (kind === "device-code") {
      say(
        `3. Open ${text(step["verificationUri"]) ?? "?"} and enter the code ${text(step["userCode"]) ?? "?"}. Waiting…`,
      );
      step = record(await rpc.sendRequest("account.deviceCodeLogin.advance", { flowId }));
      continue;
    }
    if (kind === "completed" && status === "needs-plaintext-consent") {
      const answer = await ask(
        "   The runtime may keep the sign-in only in a file in the scratch folder. Allow? [y/N]",
      );
      step = record(
        await rpc.sendRequest("account.deviceCodeLogin.advance", {
          flowId,
          allowPlaintext: answer.toLowerCase() === "y",
        }),
      );
      continue;
    }
    break;
  }
  if (step["kind"] === "error") steps.push(`error:${text(step["message"]) ?? ""}`);
  const result = record(step["result"]);
  return { steps, status: text(result["status"]), host: text(result["host"]) };
};

const listFiles = (root: string): Array<string> =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)));

const oneTurn = (launch: CopilotLaunch, ask: Ask) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        let ids = 0;
        const session = yield* openCopilotSession(
          { launch, newMessageId: () => MessageId.make(`probe-${++ids}`) },
          { threadId: ThreadId.make("probe"), cwd: launch.cwd, outwardGate: "all" },
        );
        const seen: Array<string> = [];
        let reply = "";
        const done = yield* Effect.forkScoped(
          session.events.pipe(
            Stream.takeUntil((event: AgentEvent) => event.type === "turnEnd"),
            Stream.runForEach((event) =>
              Effect.promise(async () => {
                if (event.type === "chunk" && event.chunk.type === "text-delta")
                  reply += event.chunk.delta;
                if (event.type === "chunk") return;
                seen.push(event.type === "turnEnd" ? `turnEnd:${event.reason}` : event.type);
                if (event.type === "usage") say(`   Usage: ${JSON.stringify(event.tokens)}`);
                if (event.type !== "request" || event.request.kind !== "approval") return;
                const request = event.request;
                const yes =
                  (
                    await ask(
                      `   Copilot asks: ${request.toolName} ${JSON.stringify(request.input)}. Allow once? [y/N]`,
                    )
                  ).toLowerCase() === "y";
                await Effect.runPromise(
                  session
                    .respond(request.id, {
                      kind: "approval",
                      decision: yes ? "allow" : "deny",
                      scope: "once",
                    })
                    .pipe(Effect.ignore),
                );
              }),
            ),
          ),
        );
        say("7. One turn: Copilot is asked to run `echo gram-probe`.");
        yield* session.send({
          text: "Run the shell command `echo gram-probe`, then reply with its output and nothing else.",
        });
        yield* Fiber.join(done);
        say(`   Reply: ${reply.trim()}`);
        return { events: seen, reply: reply.trim() };
      }),
    ).pipe(Effect.catch((error) => Effect.succeed({ error: error.message }))),
  );
