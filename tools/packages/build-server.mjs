#!/usr/bin/env node
// Builds the server and the web app as a folder that runs on its own, which the server's image is
// (docker/Dockerfile): `server.mjs`, one bundle of the server's entry, so a start reads one file
// instead of thousands; beside it what the server starts or reads by itself; `web`, the built web
// app; and `node_modules` with the packages a bundle can't hold, copied from this checkout's
// install, so at the lockfile's versions. It runs on this machine's system and architecture only.
//
//   bun run --filter @gram/web build && node tools/packages/build-server.mjs <folder>
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { bundle } from "./bundle.mjs";
import { installedClosure, NATIVE, standaloneServer } from "./lib.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const target = process.argv[2];
if (target === undefined) throw new Error("Pass the folder to build into");
const out = resolve(target);
const web = join(root, "apps/web/dist");
if (!existsSync(join(web, "index.html"))) throw new Error("Build the web app first (apps/web)");

mkdirSync(out, { recursive: true });
for (const { file, input, format } of standaloneServer.bundles) {
  // oxlint-disable-next-line no-await-in-loop -- one build at a time keeps the image build's memory low
  writeFileSync(join(out, file), await bundle(root, input, format));
}
cpSync(web, join(out, "web"), { recursive: true });
cpSync(join(root, "docs/orchestration/playbooks"), join(out, "playbooks"), { recursive: true });
cpSync(join(root, "LICENSE"), join(out, "LICENSE"));

const fromPackage = (folder) => createRequire(join(root, "packages", folder, "package.json"));
cpSync(fromPackage("server").resolve("ghostty-web/ghostty-vt.wasm"), join(out, "ghostty-vt.wasm"));

/** The folder of package `name` as `from` (a folder) finds it, or `undefined`. */
const folderOf = (name, from) => {
  for (let at = from; ; at = dirname(at)) {
    const found = join(at, "node_modules", name);
    if (existsSync(join(found, "package.json"))) return found;
    if (at === dirname(at)) return undefined;
  }
};
const manifestIn = (folder) => JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
const users = ["git", "server", "agents"].map((folder) => join(root, "packages", folder));
const installed = installedClosure({
  names: [...NATIVE, ...standaloneServer.beside(process.platform, process.arch)],
  alone: standaloneServer.alone,
  from: users,
  folderOf,
  manifestIn,
});
for (const [name, folder] of installed)
  cpSync(folder, join(out, "node_modules", name), { recursive: true, dereference: true });

const { version, engines } = manifestIn(root);
writeFileSync(
  join(out, "package.json"),
  `${JSON.stringify({ name: "gram", version, private: true, license: "MIT", engines: { node: engines.node } }, null, 2)}\n`,
);
// What the checkout was built from, when whoever made it wrote that down.
if (existsSync(join(root, "REVISION"))) cpSync(join(root, "REVISION"), join(out, "REVISION"));
console.log(`gram server built in ${out}: ${installed.size} packages beside it`);
