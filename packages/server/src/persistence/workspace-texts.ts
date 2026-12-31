import {
  briefFooterOf,
  type FeatureStage,
  modelSlotOf,
  routineNameKey,
  sharedFooterOf,
  type WorkspaceId,
  WorkspaceState,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import type { SqlClient, SqlError } from "../platform/unstable.ts";
import { DAY_MS } from "../zone-time.ts";
import { decodeStored } from "./stored.ts";
import {
  changeHolds,
  type makeWordsSourceRows,
  NOBODY_KNOWN,
  ofOwn,
  ofThread,
  sourcesIn,
  type WordsSource,
} from "./words-sources.ts";

/**
 * One text people keep in a workspace, whole: a routine, the footer of every brief, the note on one
 * worker model, a feature's or a group's plan and note, or its name.
 */
export type TextKey = string;

export const FOOTER: TextKey = "footer:";
/** The standing instructions of the shared project a workspace is part of. */
export const SHARED_FOOTER: TextKey = "shared:footer";
export const modelText = (slot: object): TextKey =>
  `model:${JSON.stringify(Object.entries(slot).toSorted(([a], [b]) => (a < b ? -1 : 1)))}`;
export const routineText = (id: string): TextKey => `routine:${id}`;
/** A feature or a group: its name, and with it its plan and note. */
export const featureText = (slug: string): TextKey => `feature:${slug}`;
export const groupText = (slug: string): TextKey => `group:${slug}`;
/** A piece of work in What's next, by its title. */
export const nextText = (title: string): TextKey => `next:${title}`;
/** The stage, plan and note of a feature or a group (`featureText`, `groupText`). */
export const stageOf = (key: TextKey): TextKey => `stage:${key}`;

const kindOf = (key: TextKey) => key.slice(0, key.indexOf(":"));
const comesBackByItsId = (key: TextKey) => kindOf(key) === "routine";
const nameAndStage = (key: TextKey) => {
  const named = kindOf(key) === "stage" ? key.slice(stageOf("").length) : key;
  return ["feature", "group"].includes(kindOf(named)) ? [named, stageOf(named)] : [key];
};

export interface WorkspaceText {
  readonly says: string;
  /** What of it is a text by itself: whoever wrote one of these has it back when it returns. */
  readonly parts: ReadonlyArray<string>;
  /** What to call it to a person, which says nothing of it but a routine's or a feature's name. */
  readonly called: string;
  /** What an agent that is told of it reads. */
  readonly toldAs: string;
  /** A feature's or a group's stage, and its steps. */
  readonly labels?: ReadonlyArray<string>;
}

const stageText = (of: string, slug: string, { note, plan, stage }: FeatureStage) => ({
  says: JSON.stringify([stage, plan, note]),
  parts: [
    ...(plan === undefined || plan.length === 0 ? [] : [JSON.stringify(plan)]),
    ...(note === undefined || note.trim() === "" ? [] : [note]),
  ],
  called: `the plan and note of ${of} "${slug}"`,
  toldAs: slug,
  labels: [stage, ...(plan ?? [])],
});

/** Every text a workspace keeps. One that is empty or gone isn't in it. */
export const textsOf = (state: WorkspaceState): ReadonlyMap<TextKey, WorkspaceText> => {
  const { charter, groups = {}, next, shared, stages = {} } = state;
  const texts = new Map<TextKey, WorkspaceText>();
  const footer = briefFooterOf(charter);
  if (footer !== undefined)
    texts.set(FOOTER, {
      says: footer,
      parts: [footer],
      called: "the text added to every worker's brief",
      toldAs: footer,
    });
  const theirs = sharedFooterOf(shared);
  if (theirs !== undefined)
    texts.set(SHARED_FOOTER, {
      says: theirs.footer,
      parts: [theirs.footer],
      called: `the text the shared project "${theirs.name}" adds to every worker's brief`,
      toldAs: theirs.footer,
    });
  for (const model of charter.workerModels ?? []) {
    const note = model.useFor?.trim() ?? "";
    if (note === "") continue;
    const slot = modelSlotOf(model);
    const key = modelText(slot);
    const { parts = [], says = "" } = texts.get(key) ?? {};
    texts.set(key, {
      says: `${says}${note}\n`,
      parts: [...parts, note],
      called: `the note on worker model "${"model" in slot ? slot.model : Object.values(slot).join(" ")}"`,
      toldAs: note,
    });
  }
  for (const { brief, id, name } of charter.routines ?? [])
    texts.set(routineText(id ?? `named ${routineNameKey(name)}`), {
      says: JSON.stringify([name, brief]),
      parts: [brief],
      called: `the routine "${name}"`,
      toldAs: name,
    });
  for (const [slug, stage] of Object.entries(stages))
    texts.set(stageOf(featureText(slug)), stageText("feature", slug, stage));
  for (const [slug, { stage }] of Object.entries(groups)) {
    const called = `the name of group "${slug}"`;
    texts.set(groupText(slug), { says: slug, parts: [], called, toldAs: slug });
    if (stage !== undefined) texts.set(stageOf(groupText(slug)), stageText("group", slug, stage));
  }
  for (const item of next?.items ?? [])
    texts.set(nextText(item.title), {
      says: JSON.stringify(item),
      parts: [item.why, item.clashes, item.needs].filter((part) => part !== undefined),
      called: `"${item.title}" in What's next`,
      toldAs: item.title,
    });
  return texts;
};

const clearedAndAnew = (key: TextKey, now: WorkspaceText, earlier: ReadonlyArray<WorkspaceText>) =>
  kindOf(key) === "stage" &&
  now.parts.length === 0 &&
  !earlier.some(({ labels = [], parts }) =>
    [...labels, ...parts].some((each) => now.labels?.includes(each)),
  );

/** What `ThreadStore` has of these. */
export interface WorkspaceTextStore {
  /**
   * The writers of those of `keys` that are texts of the workspace's, of all of them with `"all"`. For
   * whatever tells an agent such a text: they all go with it, whether or not that text changed.
   */
  textWriters(
    state: WorkspaceState,
    keys: Iterable<TextKey> | "all",
  ): Effect.Effect<ReadonlyArray<WordsSource>>;
  /** Each text of a workspace's with its own writers, a name apart from its plan and note. */
  textsWithWriters(state: WorkspaceState): Effect.Effect<ReadonlyArray<WrittenText>>;
}

export interface WrittenText extends Pick<WorkspaceText, "called" | "toldAs"> {
  /** How a person takes it out: a stage can't be emptied, nor a name. */
  readonly kind: "text" | "stage" | "name";
  readonly writers: ReadonlyArray<WordsSource>;
}

const rowOf = (id: WorkspaceId, key: TextKey) => `text:${id}:${key}`;
/** The thread whose own agent set all of a text that has everyone's in that thread as its writers. */
export const ownRow = (id: string, key: TextKey) => `text:${id}:own:${key}`;
const saidRow = (id: WorkspaceId, key: TextKey) => `text:${id}:said:${key}`;
const hashOf = (id: WorkspaceId, says: string) =>
  createHash("sha256")
    .update(JSON.stringify([id, says.trim()]))
    .digest("base64url")
    .slice(0, 22);
/** How long, and of how many texts a workspace, the writers of removed ones are kept. */
export const REMOVED_KEPT_MS = 30 * DAY_MS;
export const REMOVED_KEPT = 2_000;
const beforeRow = (id: WorkspaceId) => `before:${id}`;

/**
 * Who wrote each text of a workspace. Whoever writes something of one stays its writer until it is
 * emptied or removed: somebody else's edit only adds them. What came of a text isn't judged. So one
 * that is new in the write that removed others of its kind, as by another name or for another model,
 * has the writers of all of those. And one that says the very same as a removed one, as an undo or a
 * window from before saves it, has that one's: they are kept for a while under a hash of what it said.
 *
 * A feature's or a group's stage can't be emptied. So one left with neither plan nor note is a new
 * text, unless its stage is a word of what was there. A name has writers of its own, for good.
 *
 * What a text said is kept with its writers as a hash too. Where it says something else now, or has no
 * writers, a release from before this wrote it, and nobody can tell who did. The texts there were as
 * this came get theirs at the workspace's first write (`beforeRow`):
 * everyone's in the thread its orchestrator had then, but for a stage that thread's own agent set (`ownRow`).
 */
export const makeWorkspaceTextRows = (
  sql: SqlClient.SqlClient,
  rows: ReturnType<typeof makeWordsSourceRows>,
) => {
  const ownApart = (id: WorkspaceId, key: TextKey, sources: ReadonlyArray<WordsSource>) =>
    Effect.map(rows.kept(ownRow(id, key)), (own = []) =>
      sources.map((source) =>
        own.some((each) => ofThread(each) === source) ? ofOwn(source.slice(7)) : source,
      ),
    );

  const writersOf = (
    state: WorkspaceState,
    keys: Iterable<TextKey>,
  ): Effect.Effect<ReadonlyArray<WordsSource>, SqlError> =>
    Effect.gen(function* () {
      const { id } = state.workspace;
      const texts = textsOf(state);
      const found = new Set<WordsSource>();
      for (const key of keys) {
        const text = texts.get(key);
        const kept = yield* rows.kept(rowOf(id, key));
        const all =
          kept ?? (text === undefined ? [] : ((yield* rows.kept(beforeRow(id))) ?? [NOBODY_KNOWN]));
        for (const source of yield* ownApart(id, key, all)) found.add(source);
        const [said] = (yield* rows.kept(saidRow(id, key))) ?? [];
        if (text !== undefined && said !== undefined && said !== hashOf(id, text.says))
          found.add(NOBODY_KNOWN);
      }
      return [...found];
    });

  const writers = (state: WorkspaceState, keys: Iterable<TextKey> | "all") =>
    writersOf(
      state,
      new Set((keys === "all" ? [...textsOf(state).keys()] : [...keys]).flatMap(nameAndStage)),
    );

  const textsWithWriters = (state: WorkspaceState) =>
    Effect.gen(function* () {
      const found: Array<WrittenText> = [];
      for (const [key, { called, toldAs }] of textsOf(state)) {
        const kind = kindOf(key) === "stage" ? "stage" : kindOf(key) === "group" ? "name" : "text";
        found.push({ called, toldAs, kind, writers: yield* writersOf(state, [key]) });
      }
      const start = rowOf(state.workspace.id, featureText(""));
      const names = yield* sql<{ key: string }>`SELECT key FROM words_for_later
        WHERE substr(key, 1, ${start.length}) = ${start}`;
      for (const { key } of names) {
        const slug = key.slice(start.length);
        const called = `the name of feature "${slug}"`;
        const by = yield* writersOf(state, [featureText(slug)]);
        found.push({ called, toldAs: slug, kind: "name", writers: by });
      }
      return found;
    });

  const settleBefore = (state: WorkspaceState) =>
    Effect.gen(function* () {
      const { id } = state.workspace;
      const from = yield* rows.kept(beforeRow(id));
      if (from === undefined) return;
      for (const [key, { says }] of textsOf(state)) {
        yield* rows.keep(rowOf(id, key), from);
        yield* rows.keep(saidRow(id, key), [hashOf(id, says)]);
      }
      yield* rows.drop(beforeRow(id));
    });

  const writersOfRemoved = (id: WorkspaceId, said: string) =>
    Effect.gen(function* () {
      const since = (yield* Clock.currentTimeMillis) - REMOVED_KEPT_MS;
      const [row] = yield* sql<{ sources: string }>`SELECT sources FROM removed_texts
        WHERE workspace_id = ${id} AND hash = ${hashOf(id, said)} AND at >= ${since}`;
      return sourcesIn(row?.sources) ?? [];
    });

  const keepRemoved = (id: WorkspaceId, said: string, of: ReadonlyArray<WordsSource>) =>
    Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis;
      const all = new Set([...(yield* writersOfRemoved(id, said)), ...of]);
      yield* sql`INSERT INTO removed_texts (workspace_id, hash, sources, at)
        VALUES (${id}, ${hashOf(id, said)}, ${JSON.stringify([...all])}, ${at})
        ON CONFLICT (workspace_id, hash) DO UPDATE SET sources = excluded.sources, at = excluded.at`;
      yield* sql`DELETE FROM removed_texts WHERE workspace_id = ${id} AND (at < ${at - REMOVED_KEPT_MS}
        OR hash IN (SELECT hash FROM removed_texts WHERE workspace_id = ${id}
          ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ${REMOVED_KEPT}))`;
    });

  const written = (before: WorkspaceState | "unreadable" | undefined, state: WorkspaceState) =>
    Effect.gen(function* () {
      const id = state.workspace.id;
      const known = before === "unreadable" ? undefined : before;
      if (known !== undefined) yield* settleBefore(known);
      const now = textsOf(state);
      const was = known === undefined ? new Map<TextKey, WorkspaceText>() : textsOf(known);
      const gone = [...was.keys()].filter((key) => !now.has(key));
      if (known !== undefined)
        for (const [key, { parts }] of was)
          for (const part of parts)
            if (!(now.get(key)?.parts ?? []).includes(part))
              yield* keepRemoved(id, part, yield* writersOf(known, [key]));
      for (const [key, text] of now) {
        if (was.get(key)?.says === text.says) continue;
        const mayComeFrom = was.has(key)
          ? [key]
          : [key, ...gone.filter((other) => kindOf(other) === kindOf(key))];
        const earlier = mayComeFrom.flatMap((each) => was.get(each) ?? []);
        const anew = earlier.length > 0 && clearedAndAnew(key, text, earlier);
        const had = known === undefined || anew ? [] : yield* writersOf(known, mayComeFrom);
        const unread = before === "unreadable" ? yield* writersOf(state, [key]) : [];
        const all = new Set([...had, ...unread, ...(yield* changeHolds)]);
        for (const part of text.parts)
          for (const source of yield* writersOfRemoved(id, part)) all.add(source);
        yield* rows.keep(rowOf(id, key), [...all]);
        yield* rows.keep(saidRow(id, key), [hashOf(id, text.says)]);
        yield* rows.drop(ownRow(id, key));
      }
      for (const key of gone.filter((each) => !comesBackByItsId(each))) {
        yield* rows.drop(rowOf(id, key));
        yield* rows.drop(saidRow(id, key));
        yield* rows.drop(ownRow(id, key));
      }
    });

  return {
    writers,
    textsWithWriters,
    written,
    /** Before every write of a workspace, inside its transaction, by whoever makes it (`changeHolds`). */
    writing: (state: WorkspaceState) =>
      Effect.gen(function* () {
        const { id } = state.workspace;
        yield* rows.begin(id, yield* changeHolds);
        const [held] = yield* sql<{ data: string }>`SELECT data FROM workspaces WHERE id = ${id}`;
        const before = held === undefined ? undefined : decodeStored(WorkspaceState, held.data);
        yield* written(before?.ok === false ? "unreadable" : before?.value, state);
      }),
    /** A feature by another name, around the `write` that gives it: whoever gave one stays with it. */
    renaming: <E, R>(
      before: WorkspaceState,
      from: string,
      to: string,
      write: Effect.Effect<void, E, R>,
    ) =>
      Effect.gen(function* () {
        const { id } = before.workspace;
        const named = (slug: string) => rows.kept(rowOf(id, featureText(slug)));
        const had = [...((yield* named(from)) ?? []), ...((yield* named(to)) ?? [])];
        yield* write;
        const all = new Set([...had, ...(yield* changeHolds)]);
        yield* rows.keep(rowOf(id, featureText(to)), [...all]);
        yield* rows.drop(rowOf(id, featureText(from)));
      }),
    forget: (id: WorkspaceId) =>
      Effect.andThen(
        Effect.andThen(
          sql`DELETE FROM workspace_acts WHERE workspace_id = ${id}`,
          sql`DELETE FROM removed_texts WHERE workspace_id = ${id}`,
        ),
        sql`DELETE FROM words_for_later WHERE key = ${beforeRow(id)}
        OR substr(key, 1, ${rowOf(id, "").length}) = ${rowOf(id, "")}`,
      ).pipe(Effect.asVoid),
  };
};
