import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Connect, Plugin, ViteDevServer } from "vite";

/** The presets file Gram ships, which the studio reads and writes. */
export const PRESETS_FILE = fileURLToPath(
  new URL("../src/companion/presets/companion-presets.json", import.meta.url),
);

const ROUTE = "/__studio/presets";

const reply = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
};

const readBody = (req: IncomingMessage, limit: number): Promise<string | undefined> =>
  new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit * 4) {
        resolve(undefined);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => resolve(undefined));
  });

/**
 * The studio's dev server: `/` goes to the studio page, `GET /__studio/presets` answers the file
 * Gram ships, and `POST /__studio/presets` checks a set (`checkPresetsBody`, loaded through Vite so
 * it reads skins exactly as the app does) and replaces that file in one rename. A save must carry
 * `x-studio: 1`, which another web page can't send to this server without a preflight it never
 * answers. `file` is the presets file; tests point it elsewhere.
 */
export const studioPlugin = (file: string = PRESETS_FILE): Plugin => ({
  name: "gram-studio",
  apply: "serve",
  configureServer(server: ViteDevServer) {
    const handle: Connect.NextHandleFunction = (req, res) => {
      if (req.method === "GET") {
        readFile(file, "utf8").then(
          (text) => {
            res.setHeader("content-type", "application/json");
            res.setHeader("cache-control", "no-store");
            res.end(text);
          },
          () => reply(res, 404, { message: "The presets file isn't there." }),
        );
        return;
      }
      if (req.method !== "POST") return reply(res, 405, { message: "GET or POST." });
      if (req.headers["x-studio"] !== "1") return reply(res, 403, { message: "Not the studio." });
      void (async () => {
        const { checkPresetsBody, PRESETS_BODY_MAX } =
          await server.ssrLoadModule("/studio/save-presets.ts");
        const body = await readBody(req, PRESETS_BODY_MAX);
        if (body === undefined) return reply(res, 413, { message: "That set is too large." });
        const checked = checkPresetsBody(body);
        if (!checked.ok) return reply(res, checked.status, { message: checked.message });
        const temp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
        await writeFile(temp, checked.text, "utf8");
        await rename(temp, file);
        reply(res, 200, { count: checked.count });
      })().catch((error: unknown) =>
        reply(res, 500, { message: error instanceof Error ? error.message : "Couldn't save." }),
      );
    };
    server.middlewares.use(ROUTE, handle);
    server.middlewares.use((req, _res, next) => {
      if (req.url === "/") req.url = "/studio/index.html";
      next();
    });
  },
});
