import { SHARED_FILES_MAX } from "@gram/contracts/server";

/** What a note says of a copy's state: `SharedStatus` without what only the tools need. */
export interface SharedNoteStatus {
  readonly files: number;
  readonly bytes: number;
  readonly hostId?: string;
  readonly checkedAt?: number;
  readonly arrived?: number;
  readonly standIns?: number;
  readonly owedUp?: number;
  readonly inStepAt?: number;
  readonly atLimit: ReadonlyArray<"files" | "bytes">;
}

const count = (n: number) => n.toLocaleString("en-US");

const mibOf = (bytes: number): string => {
  const mib = bytes / 2 ** 20;
  return `${mib < 10 ? mib.toFixed(1) : Math.round(mib).toLocaleString("en-US")} MiB`;
};

const clockUtc = (ms: number): string => `${new Date(ms).toISOString().slice(11, 16)} UTC`;

const filesOf = (status: SharedNoteStatus) =>
  `${count(status.files)} ${status.files === 1 ? "file" : "files"} (${mibOf(status.bytes)})`;

const copyStateLine = (status: SharedNoteStatus): string => {
  const limits = [
    ...(status.atLimit.includes("files")
      ? [
          `It is at its limit of ${count(SHARED_FILES_MAX)} files: files later in name order aren't carried.`,
        ]
      : []),
    ...(status.atLimit.includes("bytes")
      ? ["This machine's copy is full and takes in nothing more until a delete makes room."]
      : []),
  ];
  if (status.hostId === undefined)
    return [
      `It holds ${filesOf(status)}. This is the control plane's own copy: what is written here is here at once, and a change made on another machine arrives within seconds of its next sync.`,
      ...limits,
    ].join(" ");
  const waits =
    "`shared_get` waits for files another thread says it wrote; `shared_status` says how far along this copy is.";
  const arrived = status.arrived;
  const standIns = status.standIns ?? 0;
  const behind = arrived === undefined || arrived + standIns < status.files;
  const state = !behind
    ? status.inStepAt === undefined
      ? `It holds ${filesOf(status)}; this machine's copy had them all as of ${clockUtc(status.checkedAt ?? 0)}, and changes go both ways within seconds while it is connected.`
      : `It holds ${filesOf(status)}, complete here as of ${clockUtc(status.inStepAt)}. Changes go both ways within seconds while this machine is connected.`
    : arrived === undefined
      ? `This machine's copy is still arriving: ${filesOf(status)} in all, old and large files last.`
      : `This machine's copy is still arriving: ${count(arrived + standIns)} of ${filesOf(status)}; old and large files come last.`;
  const lazy =
    standIns === 0
      ? []
      : [
          `${count(standIns)} of them aren't on this machine: each has a \`<name>.gram-remote\` file beside its path saying what it is, and \`shared_get\` brings it. Deleting a \`.gram-remote\` file deletes the file it stands for on every machine; a moved or renamed one is put back where it belongs, so fetch a file before you move it.`,
        ];
  const up =
    status.owedUp === undefined || status.owedUp === 0
      ? []
      : [`${count(status.owedUp)} of this machine's files haven't reached the other copies yet.`];
  return [state, ...lazy, ...up, ...limits, waits].join(" ");
};

/**
 * What a session is told about its shared folder, beside the folder itself. The folder's path
 * differs from machine to machine, so `<shared>` names it in text meant for another thread: each
 * reader's own note says what `<shared>` is where it runs.
 */
export const sharedFolderNote = (path: string, status?: SharedNoteStatus): string =>
  [
    `Shared folder: ${path}`,
    `Threads in this workspace read and write this folder, on this machine and on others, and it is kept when threads end and machines stop. Put files there that other threads need or that should outlive this thread: notes, data, reports, images. A file over 64 MB stays where it was written; when two threads change the same file at once, the later write wins. Don't put credentials there.${status === undefined ? "" : ` ${copyStateLine(status)}`}`,
    `On another machine this folder has another path. In anything another thread reads (a brief, a message, a report), write its files as \`<shared>/…\`, and read \`<shared>\` in what others send you as ${path}.`,
  ].join("\n");
