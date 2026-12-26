import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));

/** The packages whose code the server's bundles hold (`build-server.mjs`). */
const BUNDLED = ["agents", "contracts", "git", "server", "shell/src/modules/agent-browser"];
const NOT_SHIPPED = /\.test\.ts$|\.testing\.ts$|\/testing\.ts$|\/test-utils\.ts$|-fixture\.ts$/;
const LOOKS_BESIDE_ITSELF =
  /\bimport\.meta\.(?:url|dirname|filename|resolve)\b|\b__(?:dirname|filename)\b/;

/** What finds a file or package from where the code is, and where the server's folder has it. */
const LOOKUPS = {
  "agents/src/claude/environment.ts": "the SDK's own Claude Code, which the image leaves out",
  "agents/src/copilot/runtime.ts": "node_modules/@microsoft",
  "git/src/proc-worker-client.ts": "proc-worker.js",
  "server/src/agent-runtime/copilot-tree.ts": "node:sqlite",
  "server/src/embedding/outbox.ts": "node:sqlite",
  "server/src/gateway/owned-home.ts": "owned-walker.js",
  "server/src/host/child.ts": "gram-host.js",
  "server/src/host/launch.ts": "electron, in the desktop app only",
  "server/src/host/service.ts": "the running entry itself",
  "server/src/host/update-lock.ts": "node:sqlite",
  "server/src/playbooks/playbooks.ts": "playbooks",
  "server/src/terminal/plain-text.ts": "ghostty-vt.wasm",
  "server/src/terminal/spawn-helper.ts": "node_modules/node-pty",
  "shell/src/modules/agent-browser/headless-host.ts": "headless-host.mjs itself",
};

describe("what the server finds from where its code is", () => {
  it("is all in the folder it runs from on its own: add a new one to build-server.mjs, then here", () => {
    const packages = join(root, "packages");
    const found = BUNDLED.flatMap((folder) =>
      readdirSync(join(packages, folder), { recursive: true, encoding: "utf8" })
        .map((path) => join(folder, path).replaceAll("\\", "/"))
        .filter((path) => path.includes("/src/") && path.endsWith(".ts") && !NOT_SHIPPED.test(path))
        .filter((path) => LOOKS_BESIDE_ITSELF.test(readFileSync(join(packages, path), "utf8"))),
    );
    expect(found.toSorted()).toEqual(Object.keys(LOOKUPS).toSorted());
  });
});
