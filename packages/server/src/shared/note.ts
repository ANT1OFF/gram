import { SHARED_FILE_MAX_BYTES } from "@gram/contracts/server";
import { STAND_IN_SUFFIX } from "./stand-in.ts";

const MACHINE_COPY = `This machine has a copy of its own, and changes go both ways within seconds while it is connected. \`shared_status\` says how far along that copy is, and \`shared_get\` waits for files another thread says it wrote. A \`<name>${STAND_IN_SUFFIX}\` file beside a path says what file belongs there that isn't on this machine: \`shared_get\` brings it. Deleting one deletes the file it stands for on every machine; a moved or renamed one is put back where it belongs, so fetch a file before you move it.`;
const OWN_COPY =
  "This is the control plane's own copy: what is written here is here at once, and a change made on another machine arrives within seconds of its next sync.";

/**
 * What a session is told about its shared folder, beside the folder itself. The folder's path
 * differs from machine to machine, so `<shared>` names it in text meant for another thread: each
 * reader's own note says what `<shared>` is where it runs.
 *
 * It goes in the system prompt, passed again each time the session opens, so it says nothing that
 * changes, such as how many files there are: a prompt that differs from the last loses the
 * provider's cache of the whole conversation. `shared_status` tells that.
 */
export const sharedFolderNote = (folder: {
  readonly path: string;
  /** Whether the thread runs on another machine than the control plane's. */
  readonly onMachine: boolean;
}): string =>
  [
    `Shared folder: ${folder.path}`,
    `Threads in this workspace read and write this folder, on this machine and on others, and it is kept when threads end and machines stop. Put files there that other threads need or that should outlive this thread: notes, data, reports, images. A file over ${SHARED_FILE_MAX_BYTES / 2 ** 20} MB stays where it was written; when two threads change the same file at once, the later write wins. Don't put credentials there. ${folder.onMachine ? MACHINE_COPY : OWN_COPY}`,
    `On another machine this folder has another path. In anything another thread reads (a brief, a message, a report), write its files as \`<shared>/…\`, and read \`<shared>\` in what others send you as ${folder.path}.`,
  ].join("\n");
