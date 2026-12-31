import type { KeptRow, KeptWrite } from "./kept-rows.ts";

/** What a small file beside the database is kept as: its name, text and time. */
export const FILE_KIND = "file";

/** What an outbox's rows are kept as, before the table's name. */
export const OUTBOX_KIND = "event_sink.";

const isBeside = ({ table }: KeptRow) => table === FILE_KIND || table.startsWith(OUTBOX_KIND);

/** `pages` without the rows that are no table of the database, which go in `beside`. */
export async function* besideFrom(
  pages: AsyncIterable<KeptWrite>,
  beside: Array<KeptRow>,
): AsyncGenerator<KeptWrite> {
  for await (const page of pages) {
    beside.push(...page.rows.filter(isBeside));
    yield { ...page, rows: page.rows.filter((row) => !isBeside(row)) };
  }
}
