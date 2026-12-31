import * as Schema from "effect/Schema";

/** A file `send_file` takes from the host: its path there, its size and its bytes as base64. */
export const HostFetchedFile = Schema.Struct({
  path: Schema.String,
  size: Schema.Int,
  data: Schema.String,
});
export type HostFetchedFile = typeof HostFetchedFile.Type;

/** The most bytes one `host.files.part` carries. */
export const HOST_FILE_PART_BYTES = 4 * 2 ** 20;

/**
 * A part of a file on the host: the file's path there, its size and modification time (epoch ms,
 * whole) as they were when the part was read, and the part's bytes as base64. A reader that sees
 * the size or the time change between parts has read a file that changed under it.
 */
export const HostFilePart = Schema.Struct({
  path: Schema.String,
  size: Schema.Int,
  mtime: Schema.Int,
  data: Schema.String,
});
export type HostFilePart = typeof HostFilePart.Type;
