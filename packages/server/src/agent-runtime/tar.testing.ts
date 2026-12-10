import { gzipSync } from "node:zlib";

export interface Entry {
  readonly name: string;
  readonly type?: "0" | "5" | "2" | "1" | "x";
  readonly body?: string | Buffer;
  readonly mode?: number;
  readonly linkname?: string;
}

const header = (entry: Entry, size: number): Buffer => {
  const block = Buffer.alloc(512);
  block.write(entry.name.slice(0, 100), 0, "utf8");
  block.write(`${(entry.mode ?? 0o644).toString(8).padStart(7, "0")}\0`, 100);
  block.write("0000000\0", 108);
  block.write("0000000\0", 116);
  block.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  block.write("00000000000\0", 136);
  block.write("        ", 148);
  block.write(entry.type ?? "0", 156);
  if (entry.linkname !== undefined) block.write(entry.linkname, 157);
  block.write("ustar\0", 257);
  block.write("00", 263);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
};

/** A `.tgz` of `entries`, so tests can make the archives a vendor (or an attacker) might ship. */
export const tarGz = (entries: ReadonlyArray<Entry>): Buffer => {
  const parts: Array<Buffer> = [];
  for (const entry of entries) {
    const body = Buffer.from(entry.body ?? "");
    parts.push(header(entry, body.length), body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
};
