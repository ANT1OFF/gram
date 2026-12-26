// One file of one entry, everything inlined but the native addons, left readable: how the server
// and the worker host are built to run on their own (build-server.mjs, build-host.mjs). The same
// shape as the desktop app's own host bundle (apps/desktop/proc-worker-build.ts).
import { join } from "node:path";

import { build } from "vite";

import { NATIVE } from "./lib.mjs";

/** The code of `input` (a path under `root`) as one `format` file: `cjs` or `esm`. */
export const bundle = async (root, input, format = "cjs") => {
  const result = await build({
    configFile: false,
    logLevel: "error",
    ssr: { noExternal: true },
    build: {
      ssr: true,
      write: false,
      minify: false,
      sourcemap: false,
      rolldownOptions: {
        input: join(root, input),
        platform: "node",
        external: [...NATIVE],
        output: { format, codeSplitting: false, keepNames: true, comments: { legal: true } },
      },
    },
  });
  const chunks = (Array.isArray(result) ? result : [result])
    .flatMap((each) => each.output)
    .filter((chunk) => chunk.type === "chunk");
  if (chunks.length !== 1) throw new Error(`Expected one bundle of ${input}, got ${chunks.length}`);
  return chunks[0].code;
};
