import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { signInStepOf } from "./account.ts";
import { copilotHome, copilotHomeProblem, prepareCopilotHome } from "./runtime.ts";

let base = "";
afterEach(() => rmSync(base, { recursive: true, force: true }));

const code = (verificationUri: string) =>
  signInStepOf({ kind: "device-code", userCode: "AB-12", verificationUri, expiresIn: 900 });

describe("Copilot's sign-in steps", () => {
  it("shows a device code only for a page on github.com", () => {
    expect(code("https://github.com/login/device").kind).toBe("code");
    expect(code("http://github.com/login/device").kind).toBe("failed");
    expect(code("https://github.com.example.invalid/login/device").kind).toBe("failed");
    expect(code("javascript:alert(1)").kind).toBe("failed");
  });

  it("fails a step Gram doesn't offer rather than act on it", () => {
    expect(signInStepOf({ kind: "open-url", url: "https://example.invalid" }).kind).toBe("failed");
    expect(
      signInStepOf({ kind: "completed", result: { status: "needs-account-selection" } }).kind,
    ).toBe("failed");
    expect(signInStepOf("nonsense").kind).toBe("failed");
  });
});

describe("Gram's Copilot home", () => {
  it("refuses to start Copilot on MCP servers Gram didn't write into its home", () => {
    base = mkdtempSync(join(tmpdir(), "gram-copilot-home-"));
    const home = prepareCopilotHome(copilotHome(base));
    expect(copilotHomeProblem(home)).toBeUndefined();
    writeFileSync(join(home.root, "mcp-config.json"), "{}");
    expect(copilotHomeProblem(home)).toContain("mcp-config.json");
  });
});
