import { MessageId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach } from "vitest";

import { makeCopilotHost } from "./host.ts";
import type { CopilotRuntimeTiming } from "./owned-runtime.ts";
import { copilotHome, type CopilotLaunch } from "./runtime.ts";
import { prepareCopilotHome } from "./home.ts";

type Json = Record<string, unknown>;

export const QUICK: CopilotRuntimeTiming = {
  pingEveryMs: 20,
  pingTimeoutMs: 300,
  stopGraceMs: 300,
  callTimeoutMs: 1_000,
};

let ids = 0;

const folders: Array<string> = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** Synthetic credentials a Gram server's environment may carry for git work. */
export const PERSON_ENV = {
  GH_TOKEN: "synthetic-gh-token",
  GITHUB_TOKEN: "synthetic-github-token",
  COPILOT_GITHUB_TOKEN: "synthetic-copilot-token",
  GITHUB_COPILOT_API_TOKEN: "synthetic-api-token",
  COPILOT_API_URL: "http://127.0.0.1:9/never",
  GH_CONFIG_DIR: "/person/.config/gh",
  COPILOT_HOME: "/person/.copilot",
  GITHUB_MCP_SERVER_TOKEN: "synthetic-mcp-token",
  GH_HOST: "github.example.invalid",
  GH_ENTERPRISE_TOKEN: "synthetic-enterprise-token",
};

/** A fake runtime (`runtime-fake.ts`) in a scratch folder of its own, signed in as `auth` says. */
export const fakeLaunch = (
  auth: "user" | "gh-cli" | "none" | "home" = "user",
  extraEnv: Record<string, string> = {},
) => {
  const dir = mkdtempSync(join(tmpdir(), "gram-copilot-"));
  folders.push(dir);
  const shim = join(dir, "runtime-fake.js");
  const fake = pathToFileURL(join(import.meta.dirname, "runtime-fake.ts")).href;
  writeFileSync(
    shim,
    `import { runFakeRuntime } from ${JSON.stringify(fake)};\nrunFakeRuntime();\n`,
  );
  const record = join(dir, "record.jsonl");
  const launch: Omit<CopilotLaunch, "cwd"> = {
    runtimePath: shim,
    home: prepareCopilotHome(copilotHome(join(dir, "data"))),
    inheritedEnv: {
      PATH: process.env["PATH"],
      HOME: dir,
      ...PERSON_ENV,
      FAKE_COPILOT_RECORD: record,
      FAKE_COPILOT_AUTH: auth,
      ...extraEnv,
    },
  };
  const recorded = (): ReadonlyArray<Json> =>
    readFileSync(record, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as Json);
  const requests = (method: string) =>
    recorded()
      .filter((entry) => entry["kind"] === "request" && entry["method"] === method)
      .map((entry) => entry["params"] as Json);
  return { dir, launch, recorded, requests };
};

export const hostOf = (fake: ReturnType<typeof fakeLaunch>, platform?: NodeJS.Platform) =>
  makeCopilotHost({
    ...(platform === undefined ? {} : { platform }),
    runtimePath: Effect.succeed(fake.launch.runtimePath),
    home: fake.launch.home,
    inheritedEnv: Effect.succeed(fake.launch.inheritedEnv),
    workDir: fake.dir,
    newMessageId: () => MessageId.make(`host-message-${++ids}`),
    timing: QUICK,
  });
