import type { DeviceRefusalReason } from "@gram/contracts";
import type { Allowance } from "./beforehand.ts";
import type { DeviceGateOptions } from "./gate-types.ts";
import type { DeviceLogEntry } from "./log.ts";
import type { RequestBy } from "./request-by.ts";
import type { CommandResult } from "./runner.ts";

/**
 * Requests refused before any ask is shown cost the server nothing in the person's attention, so
 * it could make the device write lines for ever. At most this many are logged in a window; the
 * rest are counted, and one line says how many weren't logged.
 */
export const UNASKED_LOGGED_PER_WINDOW = 20;
export const UNASKED_LOG_WINDOW_MS = 10 * 60_000;
/** How much of the server's command or path a line refused before any ask keeps. */
export const UNASKED_WHAT_MOST = 512;

/** What a gate writes in the person's record of what was asked. */
export const makeGateLog = (
  options: Pick<DeviceGateOptions, "elapsed" | "log" | "now" | "origin" | "workspace">,
) => {
  const elapsed = options.elapsed ?? (() => performance.now());
  let unaskedLogged: Array<number> = [];
  let unaskedDropped = 0;

  const record = (
    payload: RequestBy,
    kind: DeviceLogEntry["kind"],
    folder: string,
    what: string,
    answer: DeviceLogEntry["answer"],
    result?: CommandResult,
    allowance?: Allowance,
  ) =>
    options
      .log({
        time: options.now(),
        origin: options.origin,
        workspace: options.workspace,
        thread: payload.thread.id,
        threadTitle: payload.thread.title,
        folder,
        kind,
        what,
        answer,
        ...(allowance === undefined ? {} : { standing: true }),
        ...(result?.code === undefined ? {} : { exitCode: result.code }),
        ...(result?.signal === undefined ? {} : { signal: result.signal }),
        ...(result === undefined ? {} : { timedOut: result.timedOut }),
      })
      .catch(() => undefined);

  const recordUnasked = (
    payload: RequestBy,
    kind: DeviceLogEntry["kind"],
    folder: string,
    what: string,
    answer: DeviceRefusalReason,
  ) => {
    const from = elapsed() - UNASKED_LOG_WINDOW_MS;
    unaskedLogged = unaskedLogged.filter((time) => time > from);
    if (unaskedLogged.length >= UNASKED_LOGGED_PER_WINDOW) {
      unaskedDropped += 1;
      return;
    }
    unaskedLogged.push(elapsed());
    if (unaskedDropped > 0) {
      const dropped = unaskedDropped;
      unaskedDropped = 0;
      void record(
        payload,
        kind,
        "",
        `${dropped} more requests refused before any ask were not logged.`,
        answer,
      );
    }
    void record(
      payload,
      kind,
      folder,
      what.length > UNASKED_WHAT_MOST ? `${what.slice(0, UNASKED_WHAT_MOST)}…` : what,
      answer,
    );
  };

  return { record, recordUnasked };
};
