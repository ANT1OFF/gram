import { describe, expect, it } from "@effect/vitest";
import { operatorSignInFrom } from "./operator-sign-in-env.ts";

describe("the sign-in a provisioned machine's host is started with", () => {
  it("is the helper named for it and the endpoint, and nothing else of the environment", () => {
    expect(
      operatorSignInFrom({
        GRAM_HOST_CLAUDE_KEY_HELPER: "/bin/cat /synthetic/key-file",
        ANTHROPIC_BASE_URL: "https://models.example.invalid",
        ANTHROPIC_API_KEY: "synthetic-key",
        ANTHROPIC_CUSTOM_HEADERS: "x-synthetic: 1",
      }),
    ).toEqual({
      operatorSignIn: {
        apiKeyHelper: "/bin/cat /synthetic/key-file",
        baseUrl: "https://models.example.invalid",
      },
    });
  });

  it("is none without a helper", () => {
    expect(operatorSignInFrom({ ANTHROPIC_BASE_URL: "https://models.example.invalid" })).toEqual(
      {},
    );
    expect(operatorSignInFrom({ GRAM_HOST_CLAUDE_KEY_HELPER: " " })).toEqual({});
  });
});
