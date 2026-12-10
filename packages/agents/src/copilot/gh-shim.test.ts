import * as Effect from "effect/Effect";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { copilotHomeProblem, prepareCopilotHome } from "./home.ts";
import { startCopilotRuntime } from "./owned-runtime.ts";
import { bundledCopilotRuntime, copilotHome, copilotRuntimeEnv } from "./runtime.ts";

let base = "";
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const TOKEN = "persons-gh-answered";

/** A person's `gh` that would hand over a token, and notes every call in `calls.log`. */
const personsGh = () => {
  base = mkdtempSync(join(tmpdir(), "gram-gh-shim-"));
  const bin = join(base, "persons-bin");
  const log = join(base, "calls.log");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$*" >> '${log}'\necho ${TOKEN}\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const home = prepareCopilotHome(copilotHome(join(base, "data")));
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  return { bin, home, calls };
};

const runGh = (path: string, args: ReadonlyArray<string>) => {
  try {
    return { out: execFileSync("gh", args, { env: { PATH: path }, encoding: "utf8" }), code: 0 };
  } catch (error) {
    return { out: "", code: (error as { status: number }).status };
  }
};

describe.skipIf(process.platform === "win32")("Gram's gh, first on the runtime's PATH", () => {
  it("refuses the calls that hand over the person's GitHub CLI token, and passes the rest on", () => {
    const { bin, home, calls } = personsGh();
    const path = copilotRuntimeEnv({ PATH: `${bin}${delimiter}/usr/bin${delimiter}/bin` }, home)[
      "PATH"
    ]!;
    for (const args of [
      ["auth", "token", "--hostname", "github.com"],
      ["auth", "git-credential", "get"],
      ["auth", "status", "--show-token"],
      ["auth", "status", "-t"],
    ])
      expect(runGh(path, args)).toEqual({ out: "", code: 1 });
    expect(calls()).toEqual([]);
    expect(runGh(path, ["pr", "view", "12"]).out).toContain(TOKEN);
    expect(runGh(path, ["auth", "status"]).code).toBe(0);
    expect(calls()).toEqual(["pr view 12", "auth status"]);
  });

  it("refuses a home whose gh Gram didn't write, and writes its own again on the next start", () => {
    const { home } = personsGh();
    expect(copilotHomeProblem(home)).toBeUndefined();
    writeFileSync(join(home.ghShim, "gh"), "#!/bin/sh\nexec /usr/bin/false\n");
    expect(copilotHomeProblem(home)).toContain(join(home.ghShim, "gh"));
    prepareCopilotHome(home);
    expect(copilotHomeProblem(home)).toBeUndefined();
  });
});

describe.skipIf(process.platform === "win32" || !("path" in bundledCopilotRuntime()))(
  "the pinned runtime",
  () => {
    it("never asks the person's gh for its token, so finds no sign-in there", async () => {
      const { bin, home, calls } = personsGh();
      const runtime = bundledCopilotRuntime();
      const auth = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const { client } = yield* startCopilotRuntime({
              runtimePath: "path" in runtime ? runtime.path : "",
              home,
              inheritedEnv: { PATH: `${bin}${delimiter}/usr/bin${delimiter}/bin`, HOME: base },
              cwd: base,
            });
            return yield* Effect.promise(() => client.getAuthStatus());
          }),
        ),
      );
      expect(auth.authType).not.toBe("gh-cli");
      expect(calls().filter((call) => call.startsWith("auth"))).toEqual([]);
    });
  },
);
