import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { PRESETS_FILE, studioPlugin } from "./studio/studio-plugin.ts";

/**
 * The companion studio: the designer for the set of companions Gram ships, run on its own
 * (`bun run studio`), never from Gram. It is served on loopback; `GRAM_STUDIO_HOST` opens it to
 * another interface and `GRAM_STUDIO_ALLOWED_HOSTS` (comma-separated) names the host names it
 * answers to, `.ts.net` for a tailnet. `GRAM_STUDIO_PRESETS_FILE` points saves at another file.
 */
const listed = (value: string | undefined): string[] =>
  (value ?? "")
    .split(",")
    .map((host) => host.trim())
    .filter((host) => host !== "");

const host = process.env["GRAM_STUDIO_HOST"];

export default defineConfig({
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
    studioPlugin(process.env["GRAM_STUDIO_PRESETS_FILE"] ?? PRESETS_FILE),
  ],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    host: host === undefined || host === "" ? "127.0.0.1" : host,
    port: Number(process.env["GRAM_STUDIO_PORT"] ?? 5191),
    strictPort: true,
    allowedHosts: listed(process.env["GRAM_STUDIO_ALLOWED_HOSTS"]),
  },
});
