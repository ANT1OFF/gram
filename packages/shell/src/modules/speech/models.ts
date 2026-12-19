import { join } from "node:path";

import {
  SpeechRefusal,
  type SpeechModelAnswer,
  type SpeechModelFailure,
  type SpeechStatus,
} from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { ShellLog } from "../../core/log.ts";
import { readInstalled, type SpeechFetch } from "./download.ts";
import { DEFAULT_HF_BASE, speechManifest } from "./manifest.ts";
import { makeSpeechStore } from "./store.ts";

/**
 * Where model files come from: `GRAM_HF_BASE`, a mirror serving the Hub's `resolve` paths
 * such as npm registry's Hugging Face remote, else the Hub. HTTPS only, and no credentials in the URL: it
 * is logged and shown in errors. The pinned revision and digests stay the same whatever the host.
 */
export function speechModelBase(env: Readonly<Record<string, string | undefined>>): string {
  const base = env["GRAM_HF_BASE"]?.trim();
  return base !== undefined && /^https:\/\/[^\s/@?#]+(?:\/[^\s?#]*)?$/.test(base)
    ? base
    : DEFAULT_HF_BASE;
}

/** The store, as main's IPC calls it. A `model` is whatever the page sent. */
export interface SpeechModelStore {
  status(model: unknown): Promise<SpeechModelAnswer>;
  install(model: unknown): Promise<SpeechModelAnswer>;
  cancel(model: unknown): Promise<SpeechModelAnswer>;
  remove(model: unknown): Promise<SpeechModelAnswer>;
  /** Calls `onAnswer` with the status now and on each change, until `signal` aborts. */
  watch(model: unknown, onAnswer: (answer: SpeechModelAnswer) => void, signal: AbortSignal): void;
  /** Stops any download, keeping what arrived for the next install to resume from. */
  close(): Promise<void>;
}

export interface SpeechModelStoreOptions {
  /** `<dataDir>`; models go under `<dataDir>/speech`, where the server kept them before. */
  readonly dataDir: string;
  /** `speechModelBase(process.env)`. */
  readonly base: string;
  /** Electron's `net` (`electronFetch`), so the system proxy and the keychain's roots apply. */
  readonly fetch: SpeechFetch;
  readonly log: ShellLog;
}

const lineOf = (message: unknown): { text: string; fields: Record<string, unknown> } => {
  const parts = Array.isArray(message) ? (message as unknown[]) : [message];
  const fields: Record<string, unknown> = {};
  const words: string[] = [];
  for (const part of parts) {
    if (typeof part === "object" && part !== null) Object.assign(fields, part);
    else words.push(String(part));
  }
  return { text: words.join(" "), fields };
};

const decodeFailure = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({
      _tag: Schema.Literal("SpeechRefused"),
      model: Schema.String,
      reason: SpeechRefusal,
      message: Schema.String,
    }),
    Schema.Struct({
      _tag: Schema.Literal("FsError"),
      path: Schema.String,
      message: Schema.String,
    }),
  ]),
);

const failureOf = (error: unknown): SpeechModelFailure | undefined =>
  Option.getOrUndefined(decodeFailure(error));

const idOf = (model: unknown) => (typeof model === "string" ? model : "");

/** Opens the store, first putting back a model an update moved aside when the app quit mid-move. */
export async function openSpeechModelStore(
  options: SpeechModelStoreOptions,
): Promise<SpeechModelStore> {
  const logger = Logger.make(({ logLevel, message }) => {
    const { text, fields } = lineOf(message);
    const line = { source: "speech-models", ...fields };
    if (logLevel === "Error" || logLevel === "Fatal") options.log.error(line, text);
    else if (logLevel === "Warn") options.log.warn(line, text);
    else options.log.info(line, text);
  });
  const loggers = Logger.layer([logger]);
  const scope = Scope.makeUnsafe();
  const store = await Effect.runPromise(
    makeSpeechStore({
      root: join(options.dataDir, "speech"),
      dataDir: options.dataDir,
      base: options.base,
      fetch: options.fetch,
    }).pipe(Scope.provide(scope), Effect.provide(loggers)),
  );

  const answer = async <E>(effect: Effect.Effect<SpeechStatus, E>): Promise<SpeechModelAnswer> => {
    const exit = await Effect.runPromiseExit(effect.pipe(Effect.provide(loggers)));
    if (Exit.isSuccess(exit)) return { ok: true, status: exit.value };
    const error = failureOf(Cause.squash(exit.cause));
    if (error !== undefined) return { ok: false, error };
    throw Cause.squash(exit.cause);
  };

  return {
    status: (model) => answer(store.status(idOf(model))),
    install: (model) => answer(store.install(idOf(model))),
    cancel: (model) => answer(store.cancel(idOf(model))),
    remove: (model) => answer(store.remove(idOf(model))),
    watch: (model, onAnswer, signal) => {
      void Effect.runPromiseExit(
        Stream.runForEach(store.watch(idOf(model)), (status) =>
          Effect.sync(() => onAnswer({ ok: true, status })),
        ).pipe(Effect.provide(loggers)),
        { signal },
      ).then((exit) => {
        if (Exit.isSuccess(exit) || signal.aborted) return;
        const error = failureOf(Cause.squash(exit.cause));
        if (error !== undefined) onAnswer({ ok: false, error });
        else options.log.warn({ source: "speech-models" }, "speech model watch failed");
      });
    },
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

const refused = (model: unknown, message: string): SpeechModelAnswer => ({
  ok: false,
  error: {
    _tag: "SpeechRefused",
    model: idOf(model),
    reason: "unavailable",
    message,
  },
});

const elsewhere = (model: unknown) =>
  Promise.resolve(refused(model, "Fetch speech models in Gram, under Settings › Voice input."));

/**
 * The installed models under `<dataDir>/speech`, read and never written: for a second process (the
 * companion's own) that dictates on what the app installed. Fetching and removing stay the app's,
 * so this never races the app's store moving a model into place; asked to, it refuses with
 * `unavailable` and says where to do it.
 */
export function readOnlySpeechModels(dataDir: string): SpeechModelStore {
  const root = join(dataDir, "speech");
  const status = async (model: unknown): Promise<SpeechModelAnswer> => {
    const manifest = speechManifest(idOf(model));
    if (manifest === undefined) return refused(model, "No such speech model.");
    const installed = await readInstalled(root, manifest).catch(() => undefined);
    return {
      ok: true,
      status: {
        model: manifest,
        ...(installed === undefined ? {} : { installed: { id: manifest.id, ...installed } }),
        install: { state: "idle" },
      },
    };
  };
  return {
    status,
    install: elsewhere,
    cancel: status,
    remove: elsewhere,
    watch: (model, onAnswer, signal) => {
      if (!signal.aborted) void status(model).then((answer) => signal.aborted || onAnswer(answer));
    },
    close: () => Promise.resolve(),
  };
}
