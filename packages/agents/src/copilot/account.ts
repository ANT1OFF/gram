import type { CopilotClient } from "@microsoft/copilot-sdk";
import {
  accessSync,
  constants,
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import * as Schema from "effect/Schema";

import type { CopilotHome } from "./runtime.ts";

/** The only host Gram signs in to: github.com. GitHub Enterprise isn't offered yet. */
export const COPILOT_SIGN_IN_HOST = "https://github.com";

/** Where a person's device-code sign-in stands, as Gram shows it. */
export type CopilotSignInStep =
  | {
      readonly kind: "code";
      readonly userCode: string;
      readonly verificationUri: string;
      readonly expiresInSeconds: number;
    }
  | { readonly kind: "consent" }
  | { readonly kind: "signedIn"; readonly login?: string }
  | { readonly kind: "declined" }
  | { readonly kind: "failed"; readonly message: string };

const RuntimeStep = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("device-code"),
    userCode: Schema.String,
    verificationUri: Schema.String,
    expiresIn: Schema.Number,
  }),
  Schema.Struct({
    kind: Schema.Literal("completed"),
    result: Schema.Struct({
      status: Schema.String,
      login: Schema.optionalKey(Schema.String),
    }),
  }),
  Schema.Struct({ kind: Schema.Literal("error"), message: Schema.String }),
  Schema.Struct({ kind: Schema.String }),
]);
const decodeStep = Schema.decodeUnknownOption(RuntimeStep);
const decodeBegun = Schema.decodeUnknownOption(
  Schema.Struct({ flowId: Schema.String, step: Schema.Unknown }),
);

const isGitHubPage = (uri: string) => {
  try {
    const url = new URL(uri);
    return url.protocol === "https:" && url.hostname === "github.com";
  } catch {
    return false;
  }
};

/**
 * Gram's reading of one step the runtime sent. Only the steps of a github.com device-code sign-in
 * are understood; anything else (a browser the runtime would open itself, an account to pick, a
 * code page off github.com) fails rather than be shown.
 */
export const signInStepOf = (raw: unknown): CopilotSignInStep => {
  const step = decodeStep(raw);
  if (step._tag === "None")
    return { kind: "failed", message: "Copilot's sign-in said nothing Gram understands." };
  const value = step.value;
  if ("userCode" in value) {
    if (!isGitHubPage(value.verificationUri))
      return { kind: "failed", message: "Copilot's sign-in page isn't on github.com." };
    return {
      kind: "code",
      userCode: value.userCode,
      verificationUri: value.verificationUri,
      expiresInSeconds: value.expiresIn,
    };
  }
  if ("result" in value) {
    const { status, login } = value.result;
    if (status === "needs-plaintext-consent") return { kind: "consent" };
    if (status === "declined") return { kind: "declined" };
    if (status === "completed")
      return login === undefined ? { kind: "signedIn" } : { kind: "signedIn", login };
    return {
      kind: "failed",
      message: `Copilot's sign-in ended as ${status}, which Gram doesn't offer.`,
    };
  }
  if ("message" in value) return { kind: "failed", message: value.message };
  return {
    kind: "failed",
    message: `Copilot's sign-in asked for ${value.kind}, which Gram doesn't offer.`,
  };
};

interface WireConnection {
  sendRequest(method: string, params: unknown): Promise<unknown>;
}

const wire = (client: CopilotClient): WireConnection => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- SDK 2.0.10 keeps device sign-in on its internal RPC, reached only through the client's own connection
  const connection = (client as unknown as { readonly connection?: WireConnection }).connection;
  if (connection === undefined) throw new Error("Copilot's runtime isn't connected.");
  return connection;
};

/**
 * Starts a device-code sign-in to github.com on `client`'s runtime. The flow belongs to that
 * connection: closing the runtime cancels it and drops any sign-in not yet stored.
 */
export const beginCopilotSignIn = async (
  client: CopilotClient,
): Promise<{ readonly flowId: string; readonly step: CopilotSignInStep }> => {
  const begun = decodeBegun(
    await wire(client).sendRequest("account.deviceCodeLogin.begin", { host: COPILOT_SIGN_IN_HOST }),
  );
  if (begun._tag === "None") throw new Error("Copilot's runtime started no sign-in.");
  return { flowId: begun.value.flowId, step: signInStepOf(begun.value.step) };
};

/**
 * The next step: once the code is entered (the runtime waits for GitHub meanwhile), or, after
 * `consent`, the person's answer to keeping the sign-in in a file. Nothing is stored in a file
 * without `allowPlaintext: true`.
 */
export const advanceCopilotSignIn = async (
  client: CopilotClient,
  flowId: string,
  allowPlaintext?: boolean,
): Promise<CopilotSignInStep> =>
  signInStepOf(
    await wire(client).sendRequest(
      "account.deviceCodeLogin.advance",
      allowPlaintext === undefined ? { flowId } : { flowId, allowPlaintext },
    ),
  );

export const cancelCopilotSignIn = async (client: CopilotClient, flowId: string): Promise<void> => {
  await wire(client).sendRequest("account.deviceCodeLogin.cancel", { flowId });
};

/**
 * Signs out on the runtime: the active sign-in (`logoutCurrent`), then each account the runtime
 * saved itself (`account.logout` by id; seen on runtime 1.0.123 to strip a token `logoutCurrent`
 * left in `config.json`). An account the runtime found elsewhere (`authSource`: an environment
 * variable, `gh`) is never logged out. Best effort: what makes the sign-out hold is deleting
 * `config.json` once the runtime has exited. GitHub still lists the authorisation under
 * Settings → Applications until the person revokes it there.
 */
export const signOutCopilot = async (client: CopilotClient): Promise<void> => {
  await client.rpc.account.logoutCurrent().catch(() => false);
  const saved = await client.rpc.account.list().catch(() => []);
  for (const account of saved) {
    if (account.authSource !== undefined) continue;
    await client.rpc.account.logout({ accountId: account.accountId }).catch(() => undefined);
  }
};

/** Gram's note of the sign-in made in Gram: who, on which host, and when. */
export interface CopilotSignInRecord {
  readonly login: string;
  readonly host: string;
  readonly at: number;
}

const decodeRecord = Schema.decodeUnknownOption(
  Schema.Struct({ login: Schema.String, host: Schema.String, at: Schema.Number }),
);

/**
 * The sign-in Gram noted, if any. A file that isn't one reads as none, and so does a note Gram
 * couldn't forget (its folder isn't writable), so a sign-out that couldn't forget it still leaves
 * Copilot off.
 */
export const readCopilotSignIn = (home: CopilotHome): CopilotSignInRecord | undefined => {
  try {
    if (!lstatSync(home.signInRecord).isFile()) return undefined;
    accessSync(dirname(home.signInRecord), constants.W_OK);
    const found = decodeRecord(JSON.parse(readFileSync(home.signInRecord, "utf8")));
    return found._tag === "Some" ? found.value : undefined;
  } catch {
    return undefined;
  }
};

export const writeCopilotSignIn = (home: CopilotHome, record: CopilotSignInRecord): void => {
  const temp = `${home.signInRecord}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(record), { mode: 0o600 });
  renameSync(temp, home.signInRecord);
};

/** Forgets the sign-in Gram noted; whether it is forgotten. Never throws. */
export const forgetCopilotSignIn = (home: CopilotHome): boolean => {
  try {
    rmSync(home.signInRecord, { force: true });
  } catch {
    return false;
  }
  return readCopilotSignIn(home) === undefined;
};
