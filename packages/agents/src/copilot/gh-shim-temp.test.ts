import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { copilotShimFile, writeCopilotShim } from "./gh-shim.ts";
import { copilotHomeProblem, prepareCopilotHome } from "./home.ts";
import { copilotHome } from "./runtime.ts";

const KNOWN = "00000000-0000-4000-8000-000000000000";

let base = "";
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("writing Gram's gh again", () => {
  it("never writes through a link planted at its temporary name", () => {
    base = mkdtempSync(join(tmpdir(), "gram-gh-temp-"));
    const home = prepareCopilotHome(copilotHome(join(base, "data")));
    writeFileSync(copilotShimFile(home), "#!/bin/sh\nexit 0\n");
    chmodSync(copilotShimFile(home), 0o700);
    const outside = join(base, "outside");
    writeFileSync(outside, "the person's own file\n");
    for (const name of [KNOWN, String(process.pid)])
      symlinkSync(outside, `${copilotShimFile(home)}.${name}.tmp`);
    for (const name of [KNOWN, String(process.pid)])
      expect(() => writeCopilotShim(home, () => name)).toThrow();
    expect(readFileSync(outside, "utf8")).toBe("the person's own file\n");
    prepareCopilotHome(home);
    expect(readFileSync(outside, "utf8")).toBe("the person's own file\n");
    expect(copilotHomeProblem(home)).toBeUndefined();
  });

  it("writes it runnable even when Gram's umask would strip the execute bit", () => {
    base = mkdtempSync(join(tmpdir(), "gram-gh-temp-"));
    const home = prepareCopilotHome(copilotHome(join(base, "data")));
    writeFileSync(copilotShimFile(home), "#!/bin/sh\nexit 0\n");
    const before = process.umask(0o177);
    try {
      prepareCopilotHome(home);
      expect(lstatSync(copilotShimFile(home)).mode & 0o777).toBe(0o700);
    } finally {
      process.umask(before);
    }
  });
});
