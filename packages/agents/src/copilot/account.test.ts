import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { signInStepOf } from "./account.ts";
import { copilotHome, copilotRuntimeEnv, isWithheldFromCopilot } from "./runtime.ts";
import { copilotHomeProblem, prepareCopilotHome } from "./home.ts";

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

  it("refuses settings Gram didn't write that would route Copilot's traffic, and LSP servers", () => {
    base = mkdtempSync(join(tmpdir(), "gram-copilot-home-"));
    const home = prepareCopilotHome(copilotHome(base));
    const settings = join(home.root, "settings.json");
    writeFileSync(settings, JSON.stringify({ model: "auto" }));
    expect(copilotHomeProblem(home)).toBeUndefined();
    writeFileSync(settings, JSON.stringify({ network: { proxyUrl: "http://127.0.0.1:9" } }));
    expect(copilotHomeProblem(home)).toContain("settings.json");
    rmSync(settings);
    writeFileSync(join(home.root, "lsp-config.json"), "{}");
    expect(copilotHomeProblem(home)).toContain("lsp-config.json");
  });
});

describe("what Copilot's runtime is given", () => {
  it("withholds GitHub endpoints and tokens, and keeps the person's proxy and certificates", () => {
    for (const name of ["GITHUB_API_URL", "GITHUB_SERVER_URL", "GITHUB_HOST", "GITHUB_PAT"])
      expect(isWithheldFromCopilot(name)).toBe(true);
    for (const name of ["HTTPS_PROXY", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"])
      expect(isWithheldFromCopilot(name)).toBe(false);
  });

  it("keeps the runtime's cache in Gram's home, not one a copilot you installed shares", () => {
    const home = copilotHome("/data");
    const env = copilotRuntimeEnv({ COPILOT_CACHE_HOME: "/person/.cache/copilot" }, home);
    expect(env["COPILOT_CACHE_HOME"]).toBe(join(home.root, "cache"));
  });
});
