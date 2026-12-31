import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, esmExternalRequirePlugin } from "vite";

/**
 * The web app as a module another app mounts (`src/embed/index.ts`), in `dist-embed`: its entry,
 * `gram-web.js`, the controls for that app's own pages, `gram-web-kit.js` (`src/embed/kit.ts`), one
 * stylesheet, `gram-web.css`, and beside them the chunks and assets they load.
 * React is left for the embedding app to bring, so its own pages render in the same tree as Gram's.
 * See docs/EMBEDDED_WEB_APP.md.
 */
const REACT = [/^react($|\/)/, /^react-dom($|\/)/];

export default defineConfig({
  plugins: [
    // Must run before the React plugin so generated route files are transformed too. The route
    // tree is the checked-in one: this build never writes it.
    tanstackRouter({ target: "react", autoCodeSplitting: true, enableRouteGeneration: false }),
    react(),
    babel({ parallel: true, presets: [reactCompilerPreset()] }),
    tailwindcss(),
    // React stays outside the bundle, also for the dependencies that `require` it: a `require`
    // left in an ES module has nothing to call in a browser.
    esmExternalRequirePlugin({ external: REACT }),
  ],
  // Every chunk and asset is found from the file that names it, wherever the package is served.
  base: "./",
  // The app's own page shell (favicon, asset guard) is the embedding app's to bring.
  publicDir: false,
  build: {
    outDir: "dist-embed",
    emptyOutDir: true,
    // One stylesheet the embedding app links, rather than one per lazily loaded part.
    cssCodeSplit: false,
    // The embedding app's bundler decides what to preload; paths baked in here would be stale.
    modulePreload: false,
    chunkSizeWarningLimit: 2050,
    rolldownOptions: {
      input: {
        "gram-web": fileURLToPath(new URL("./src/embed/index.ts", import.meta.url)),
        // Gram's own controls for the embedding app's pages: the same modules the app runs.
        "gram-web-kit": fileURLToPath(new URL("./src/embed/kit.ts", import.meta.url)),
        // Its look's settings, on the app's own store, so the app mounted later has what was picked.
        "gram-web-look": fileURLToPath(new URL("./src/embed/look.tsx", import.meta.url)),
        // Its dictation for the embedding app's own prompt boxes, and the settings of it.
        "gram-web-dictation": fileURLToPath(new URL("./src/embed/dictation.tsx", import.meta.url)),
        // A thread's terminals, on a connection of their own.
        "gram-web-terminal": fileURLToPath(new URL("./src/embed/terminal.tsx", import.meta.url)),
        // A thread's side chat and files, each on a connection of its own.
        "gram-web-thread-panes": fileURLToPath(
          new URL("./src/embed/thread-panes.ts", import.meta.url),
        ),
      },
      // The entry's exports are the package's: keep them as written.
      preserveEntrySignatures: "strict",
      checks: { pluginTimings: false },
      output: {
        format: "es",
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: (asset) =>
          asset.names.some((name) => name.endsWith(".css"))
            ? "gram-web.css"
            : "assets/[name]-[hash][extname]",
      },
    },
  },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
});
