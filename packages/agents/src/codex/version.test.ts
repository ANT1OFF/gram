import { describe, expect, it } from "vitest";
import {
  codexAutoReviewSupported,
  codexOneServerStatusSupported,
  codexVersionWarning,
  compareCodexVersion,
  parseCodexCliVersion,
} from "./version.ts";

describe("Codex version policy", () => {
  it.each(["0.177.4", "0.1000.0", "0.177.4-alpha.2"])(
    "orders newer %s numerically and warns",
    (version) => {
      expect(compareCodexVersion(version)).toBe(1);
      expect(codexVersionWarning(version)).toBeDefined();
    },
  );
  it.each(["0.177.2", "0.177.3-alpha.2"])("keeps older %s below the pin", (version) => {
    expect(compareCodexVersion(version)).toBe(-1);
  });
  it.each([undefined, "0.170", "00.178.0", "0.178.0-alpha.01", "9007199254740992.0.0"])(
    "refuses unreadable %s",
    (version) => {
      expect(compareCodexVersion(version)).toBeNaN();
    },
  );
  it("ignores build metadata and preserves prerelease evidence from the probe", () => {
    expect(compareCodexVersion("0.177.3+synthetic.1")).toBe(0);
    expect(codexVersionWarning("0.177.3")).toBeUndefined();
    expect(parseCodexCliVersion("codex-cli 0.177.3-alpha.2\n")).toBe("0.177.3-alpha.2");
    expect(parseCodexCliVersion("codex-cli unknown")).toBeUndefined();
    expect(parseCodexCliVersion("codex-cli 0.177.3.1")).toBeUndefined();
    expect(parseCodexCliVersion("codex-cli 0.177.3-alpha.01")).toBeUndefined();
  });
});

describe("Codex's automatic approvals reviewer", () => {
  it.each(["0.166.0", "1.0.0", "0.167.0-alpha.1"])("is used from %s on", (version) =>
    expect(codexAutoReviewSupported(version)).toBe(true),
  );
  it.each([undefined, "0.165.9", "0.166.0-alpha.1"])("is not used on %s", (version) =>
    expect(codexAutoReviewSupported(version)).toBe(false),
  );
});

describe("asking Codex for one MCP server's status", () => {
  it.each(["0.159.0", "0.177.1", "1.0.0"])("works from %s on", (version) =>
    expect(codexOneServerStatusSupported(version)).toBe(true),
  );
  it.each([undefined, "0.158.9", "0.159.0-alpha.1"])("doesn't on %s", (version) =>
    expect(codexOneServerStatusSupported(version)).toBe(false),
  );
});
