import { describe, expect, it } from "vitest";

import { redactBoot } from "./boot-redaction.ts";

describe("redactBoot", () => {
  it("keeps a boot token out of a log line, whatever follows it", () => {
    expect(
      redactBoot(
        "electron: Failed to load URL: http://127.0.0.1:4317/?boot=abc123&x=1 with error: ERR",
      ),
    ).toBe(
      "electron: Failed to load URL: http://127.0.0.1:4317/?boot=[redacted]&x=1 with error: ERR",
    );
    expect(redactBoot('href="http://localhost:5417/?a=1&boot=deadbeef"')).toBe(
      'href="http://localhost:5417/?a=1&boot=[redacted]"',
    );
    expect(redactBoot("rebooted the server")).toBe("rebooted the server");
  });
});
