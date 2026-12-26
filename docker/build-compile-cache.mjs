// Run while the image is built, as the user and at the path the server runs under later, which the
// cache is tied to: starts the server once on an empty data folder with Node's compile cache on,
// stops it, and leaves the folder readable for everyone. Fails the build when the server doesn't
// start or leaves no cache.
//
//   node docker/build-compile-cache.mjs <cache folder> <the server's file>
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const START_LIMIT_MS = 180_000;
const LEAST_BYTES = 1_000_000;
const [cache, entry] = process.argv.slice(2);
if (cache === undefined || entry === undefined)
  throw new Error("usage: build-compile-cache.mjs <cache folder> <the server's file>");

const scratch = mkdtempSync(join(tmpdir(), "gram-compile-cache-"));
const server = spawn(process.execPath, [entry], {
  env: {
    PATH: process.env.PATH,
    HOME: scratch,
    GRAM_DATA_DIR: join(scratch, "data"),
    GRAM_EMBEDDING: "1",
    GRAM_FAKE_AGENT: "0",
    GRAM_HEADLESS: "1",
    GRAM_PORT: "0",
    NODE_COMPILE_CACHE: cache,
  },
  stdio: ["ignore", "pipe", "inherit"],
});

let started = false;
let output = "";
const limit = setTimeout(() => server.kill("SIGKILL"), START_LIMIT_MS);
server.stdout.setEncoding("utf8").on("data", (text) => {
  output = (output + text).slice(-20_000);
  if (started || !output.includes("server started")) return;
  started = true;
  server.kill("SIGTERM");
});
const code = await new Promise((resolve) => {
  server.on("close", (exitCode, signal) => resolve(exitCode ?? signal));
});
clearTimeout(limit);
rmSync(scratch, { recursive: true, force: true });
if (!started) {
  console.error(output);
  throw new Error(`the server ended (${code}) before it started`);
}

let bytes = 0;
for (const found of readdirSync(cache, { recursive: true, withFileTypes: true })) {
  const path = join(found.parentPath, found.name);
  chmodSync(path, found.isDirectory() ? 0o755 : 0o644);
  if (found.isFile()) bytes += statSync(path).size;
}
if (bytes < LEAST_BYTES)
  throw new Error(`the server left ${bytes} bytes of compiled code, too few to be its own`);
console.log(`compile cache: ${bytes} bytes`);
