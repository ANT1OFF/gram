// The embeddable package's declarations: `gram-web.d.ts`, `gram-web-kit.d.ts` and `types/`. Kept
// apart from the bundle so a test can write them and type-check an app against exactly what ships
// (src/embed/kit-types.test.ts). See docs/EMBEDDED_WEB_APP.md.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(join(webDir, "package.json"));

// Declarations for the entries. The contract imports nothing of the app; the kit re-exports
// a few of the app's components, whose declarations name only React and the libraries they wrap.
// The compiler writes one for every module those reach, so only the listed ones are kept, with
// the app's `@/` paths made relative, and anything else they turn out to need stops the build.
export const TYPES = [
  "embed/contract",
  "embed/apply-theme",
  "embed/kit",
  "embed/kit-cn",
  "embed/kit-lite",
  "embed/page",
  "components/avatar-row",
  "components/code/code-editor",
  "components/code/diff",
  "components/code/text-diff",
  "components/data-table",
  "components/empty-state",
  "components/hint",
  "components/identicon/identicon",
  "components/identicon/identicon-maker",
  "components/identicon/spec",
  "components/tree-chart",
  "components/tree-list",
  "components/ui/alert",
  "components/ui/avatar",
  "components/ui/badge",
  "components/ui/button",
  "components/ui/button-group",
  "components/ui/checkbox",
  "components/ui/collapsible",
  "components/ui/color-field",
  "components/ui/input",
  "components/ui/menu",
  "components/ui/meter",
  "components/ui/select",
  "components/ui/skeleton",
  "components/ui/switch",
  "components/ui/tabs",
  "components/ui/tooltip",
  "desktop/device-ask-place",
  "lib/machine-names",
  "lib/overlay-opened",
  "motion/shimmer",
  "settings/field-frame",
  "settings/fields",
  "settings/settings-group",
  "settings/worker-machines-row",
  "shell/side-resize",
  "shell/titlebar-popover",
  "thread/dialog-shell",
];

/** The libraries a kept declaration may name: they become the package's dependencies. */
export const TYPE_LIBRARIES = ["@base-ui/react", "class-variance-authority"];

/** Writes the package's declarations into `outDir`; throws on what the package doesn't ship. */
export function writeDeclarations(outDir) {
  const emitted = mkdtempSync(join(tmpdir(), "gram-embed-types-"));
  try {
    const tsc = join(dirname(require.resolve("typescript/package.json")), "bin/tsc");
    const result = spawnSync(
      process.execPath,
      [tsc, "--project", "tsconfig.embed.json", "--outDir", emitted],
      { cwd: webDir, encoding: "utf8" },
    );
    if (result.status !== 0)
      throw new Error(`build-embed: types failed\n${result.stdout}${result.stderr}`);
    rmSync(join(outDir, "types"), { recursive: true, force: true });
    for (const name of TYPES) {
      const depth = name.split("/").length - 1;
      const up = depth === 0 ? "./" : "../".repeat(depth);
      // The app's `@/` paths made relative, and every relative path given its `.js`, so the
      // declarations resolve under NodeNext as well as a bundler's resolution.
      const text = readFileSync(join(emitted, `${name}.d.ts`), "utf8")
        .replaceAll(
          /(from |import\()"@\/([^"]+)"/g,
          (_match, lead, path) => `${lead}"${up}${path}.js"`,
        )
        .replaceAll(
          /(from |import\()"(\.\.?\/[^"]+?)(?<!\.js)"/g,
          (_match, lead, path) => `${lead}"${path}.js"`,
        );
      for (const [, specifier] of text.matchAll(/(?:from |import\()"([^"]+)"/g)) {
        const known = specifier.startsWith(".")
          ? TYPES.includes(
              join(dirname(name), specifier).replaceAll("\\", "/").replace(/\.js$/, ""),
            )
          : specifier === "react" ||
            TYPE_LIBRARIES.some((each) => specifier === each || specifier.startsWith(`${each}/`));
        if (!known)
          throw new Error(
            `build-embed: ${name}.d.ts names "${specifier}", which the package doesn't ship`,
          );
      }
      mkdirSync(dirname(join(outDir, "types", `${name}.d.ts`)), { recursive: true });
      writeFileSync(join(outDir, "types", `${name}.d.ts`), text);
    }
  } finally {
    rmSync(emitted, { recursive: true, force: true });
  }
  writeFileSync(
    join(outDir, "gram-web.d.ts"),
    [
      'import type { MountGram, ShellLinkComponent, ShellThreadComponent, ShellThreadPanelComponent, UseShellLocation, UseShellReply } from "./types/embed/contract.js";',
      "",
      'export type * from "./types/embed/contract.js";',
      "/** Mounts Gram's web app, whole, in `options.element`. */",
      "export declare const mountGram: MountGram;",
      "/** A link to a path under the app that moves the window without loading the page again. */",
      "export declare const ShellLink: ShellLinkComponent;",
      "/** One thread inside a page of the embedding app's. */",
      "export declare const ShellThread: ShellThreadComponent;",
      "/** One thread's diff, pull request, files and terminal inside a page of the embedding app's. */",
      "export declare const ShellThreadPanel: ShellThreadPanelComponent;",
      "/** Where the window is under the app, and a way to move it. */",
      "export declare const useShellLocation: UseShellLocation;",
      "/** The reply a thread is writing, for a page that draws it itself. */",
      "export declare const useShellReply: UseShellReply;",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(outDir, "gram-web-command-words.d.ts"),
    [
      'import type { CommandIsCut, DescribeCommand, NotAllRead, OwnWords } from "./types/embed/contract.js";',
      "",
      'export type { CommandWords } from "./types/embed/contract.js";',
      "/** Says in one sentence what a shell command does. */",
      "export declare const commandWords: DescribeCommand;",
      "/** The agent's own words for a command, unless they only repeat the command. */",
      "export declare const ownWords: OwnWords;",
      "/** Whether some of a command could not be read for certain. */",
      "export declare const notAllRead: NotAllRead;",
      "/** Whether a command came cut, so no page can show all of it. */",
      "export declare const isCut: CommandIsCut;",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(outDir, "gram-web-look.d.ts"),
    [
      'import type { ReactElement } from "react";',
      'import type { LookHandle } from "./types/embed/contract.js";',
      "",
      "/** The look `LookSettings` changes, for a page that shows it without the app. */",
      "export declare const look: LookHandle;",
      "/** The part of Settings → Appearance that belongs to the person's browser. */",
      "export declare const LookSettings: () => ReactElement;",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(outDir, "gram-web-dictation.d.ts"),
    [
      'import type { ReactElement } from "react";',
      'import type { PromptDictationProps, ShellVoice } from "./types/embed/contract.js";',
      "",
      "/** Dictation for a prompt box of your own: its microphone button, and its words under the box. */",
      "export declare const PromptDictation: (props: PromptDictationProps) => ReactElement | null;",
      "/** Settings → Voice, for a page that shows it without the app. */",
      "export declare const VoiceSettings: (props: { readonly voice: ShellVoice }) => ReactElement;",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(outDir, "gram-web-terminal.d.ts"),
    [
      'import type { ReactElement } from "react";',
      'import type { ThreadTerminalProps } from "./types/embed/contract.js";',
      "",
      "/** A thread's terminals, for a page that shows them without the app. */",
      "export declare const ThreadTerminal: (props: ThreadTerminalProps) => ReactElement;",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(outDir, "gram-web-thread-panes.d.ts"),
    [
      'import type { ReactElement } from "react";',
      'import type { ThreadDrawingProps, ThreadFilesProps, ThreadSideChatProps } from "./types/embed/contract.js";',
      "",
      "/** A thread's side chat, for a page that shows it without the app. */",
      "export declare const ThreadSideChat: (props: ThreadSideChatProps) => ReactElement;",
      "/** The files of a thread's checkouts, for a page that shows them without the app. */",
      "export declare const ThreadFiles: (props: ThreadFilesProps) => ReactElement;",
      "/** A drawing an agent made in a thread, in the page's own theme. It makes no connection. */",
      "export declare const ThreadDrawing: (props: ThreadDrawingProps) => ReactElement;",
      "",
    ].join("\n"),
  );
  writeFileSync(join(outDir, "gram-web-kit.d.ts"), 'export * from "./types/embed/kit.js";\n');
  writeFileSync(
    join(outDir, "gram-web-kit-lite.d.ts"),
    'export * from "./types/embed/kit-lite.js";\n',
  );
}
