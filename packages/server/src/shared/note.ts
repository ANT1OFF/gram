/**
 * What a session is told about its shared folder, beside the folder itself. The folder's path
 * differs from machine to machine, so `<shared>` names it in text meant for another thread: each
 * reader's own note says what `<shared>` is where it runs.
 */
export const sharedFolderNote = (path: string): string =>
  [
    `Shared folder: ${path}`,
    "Threads in this workspace read and write this folder, on this machine and on others, and it is kept when threads end and machines stop. Put files there that other threads need or that should outlive this thread: notes, data, reports, images. A change reaches other machines in seconds (a file over 64 MB never); when two threads change the same file at once, the later write wins. Don't put credentials there.",
    `On another machine this folder has another path. In anything another thread reads (a brief, a message, a report), write its files as \`<shared>/…\`, and read \`<shared>\` in what others send you as ${path}.`,
  ].join("\n");
