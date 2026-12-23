import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

/**
 * `@gram/web/follow` (`src/embed/follow.ts`), into `dist-embed` beside the package's other entries:
 * the turn a thread is on, for a page that shows it without the app, and
 * `@gram/web/command-words`, what a command does in plain words. Built on their own, so such
 * a page loads none of the app. `scripts/build-embed.mjs` runs it after the main build.
 * See docs/EMBEDDED_WEB_APP.md.
 */
export default defineConfig({
  base: "./",
  publicDir: false,
  build: {
    outDir: "dist-embed",
    // The main build has written the rest of the package already.
    emptyOutDir: false,
    modulePreload: false,
    chunkSizeWarningLimit: 2050,
    rolldownOptions: {
      input: {
        "gram-web-follow": fileURLToPath(new URL("./src/embed/follow.ts", import.meta.url)),
        "gram-web-command-words": fileURLToPath(
          new URL("./src/embed/command-words.ts", import.meta.url),
        ),
      },
      preserveEntrySignatures: "strict",
      checks: { pluginTimings: false },
      output: {
        format: "es",
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/follow-[name]-[hash].js",
      },
    },
  },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
});
