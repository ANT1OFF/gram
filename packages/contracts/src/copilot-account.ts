import * as Schema from "effect/Schema";

/**
 * GitHub Copilot's sign-in made in Gram: a device-code sign-in to github.com, kept in Gram's own
 * Copilot home and never the person's `gh` login, a token in their environment or a `copilot` they
 * installed themselves.
 */

/**
 * Whether Gram has a Copilot runtime to sign in with: `ready` (installed and verified),
 * `download` (Gram fetches it, once the person agrees, through their own npm), or `unsupported`
 * on a machine Gram has no runtime for.
 */
export const CopilotRuntimeReadiness = Schema.Literals(["ready", "download", "unsupported"]);
export type CopilotRuntimeReadiness = typeof CopilotRuntimeReadiness.Type;

/** Where the sign-in stands, from signed out through the device code to signed in. */
export const CopilotSignInPhase = Schema.Union([
  Schema.Struct({ state: Schema.Literal("signedOut") }),
  Schema.Struct({ state: Schema.Literal("downloading") }),
  Schema.Struct({ state: Schema.Literal("starting") }),
  Schema.Struct({
    state: Schema.Literal("code"),
    userCode: Schema.String,
    verificationUri: Schema.String,
    expiresAt: Schema.Number,
  }),
  Schema.Struct({ state: Schema.Literal("consent") }),
  Schema.Struct({ state: Schema.Literal("finishing") }),
  Schema.Struct({ state: Schema.Literal("signingOut") }),
  Schema.Struct({ state: Schema.Literal("signedIn"), login: Schema.String, at: Schema.Number }),
]);
export type CopilotSignInPhase = typeof CopilotSignInPhase.Type;

/** Copilot's sign-in on this computer, and where it is kept. */
export const CopilotAccount = Schema.Struct({
  phase: CopilotSignInPhase,
  runtime: CopilotRuntimeReadiness,
  /** The file the runtime keeps the sign-in in, in plain text; only the runtime reads it. */
  credentialFile: Schema.String,
  /** The device id the runtime keeps in the person's own home, where Gram knows where. */
  deviceIdFile: Schema.optionalKey(Schema.String),
  /** The runtime's cache of the account's Copilot plan in the person's own home: no sign-in. */
  userCacheFile: Schema.optionalKey(Schema.String),
  /** Why the last sign-in, download or sign-out didn't go through. */
  error: Schema.optionalKey(Schema.String),
});
export type CopilotAccount = typeof CopilotAccount.Type;

/** `agentRuntime.copilotSignIn`: `download` is the person's yes to fetching the runtime first. */
export const CopilotSignInPayload = Schema.Struct({ download: Schema.Boolean });
export type CopilotSignInPayload = typeof CopilotSignInPayload.Type;

/** Why Copilot's sign-in didn't start. */
export class CopilotSignInRefused extends Schema.TaggedError<CopilotSignInRefused>()(
  "CopilotSignInRefused",
  {
    reason: Schema.Literals(["busy", "needs-download", "unsupported", "unavailable", "not-asked"]),
    message: Schema.String,
  },
) {}
