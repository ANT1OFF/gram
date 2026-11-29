import { describe, expect, it } from "vitest";
import { claudeFailure, codexFailure } from "./failure.ts";

// What Claude Code 2.1 and Codex 0.169 print for an HTTP 402 from the model API, as they printed
// it against a stub answering one: the host's words, wrapped. A 402 is a spend cap the host
// keeps, whatever the CLI calls the error; a 403 is still a refused sign-in.

const CAP_WORDS =
  "Paused at its spend cap ($25.02 of $25.00 at list price). Raise it on the Runs page.";
const CLAUDE_SAYS = `API Error: 402 ${CAP_WORDS}`;
const CODEX_SAYS = `unexpected status 402 Payment Required: ${CAP_WORDS}, url: https://gateway.example/v1/responses`;

describe("a spend cap's refusal, as the agents report it", () => {
  it("is a spend cap from Claude Code and Codex alike, whatever else they call it", () => {
    for (const tag of ["unknown", "billing_error", "authentication_failed", undefined]) {
      expect(claudeFailure(402, tag, CLAUDE_SAYS)).toMatchObject({
        kind: "costGuard",
        retryable: false,
        httpStatus: 402,
      });
    }
    expect(
      codexFailure(
        { message: CODEX_SAYS, codexErrorInfo: "other", additionalDetails: null },
        false,
      ),
    ).toMatchObject({ kind: "costGuard", httpStatus: 402, retryable: false });
    expect(
      codexFailure(
        {
          message: CODEX_SAYS,
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 402 } },
          additionalDetails: null,
        },
        false,
      ),
    ).toMatchObject({ kind: "costGuard", httpStatus: 402 });
    // A refused sign-in is still one.
    expect(claudeFailure(403, "authentication_failed", "Failed to authenticate.")).toMatchObject({
      kind: "auth",
    });
  });
});
