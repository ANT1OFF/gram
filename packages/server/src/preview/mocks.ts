import {
  isCredentialPath,
  isMockImagePath,
  isMockPagePath,
  joinPreviewTarget,
  MOCK_DIRECTIONS_MAX,
  MOCK_RECORD,
  MOCK_SHOTS,
  directionsFromShots,
  mockRefKind,
  parseMockRecord,
  pathName,
  refKind,
  refsProblem,
  splitPreviewTarget,
  visualsProblem,
  type MockCardData,
  type MockDirection,
  type QuestionChoice,
} from "@gram/contracts";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { physicalPathAsync, realPath } from "@gram/git";
import { readdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { readUpTo, resolveScopedIn } from "../fs/files.ts";
import { openInRoots } from "../fs/open-in-roots.ts";
import { insideSecret, isSecretFile, secretPlacesNow } from "../fs/secret-paths.ts";

/** Why a mock or a picture can't be shown, in words the agent can act on. */
export class MockRefused extends Data.TaggedError("MockRefused")<{ readonly message: string }> {}

const refuse = (message: string) => new MockRefused({ message });

const RECORD_MAX_BYTES = 64 * 1024;

export type Want = "file" | "dir";

/**
 * `input` as a path inside one of `roots`: a relative one against the first, an absolute one
 * against the root that holds it, lexically and through every link (`resolveScopedIn`), never a
 * file that may hold credentials by the name given or the file it really is, nor one in
 * the deployment's `secrets` as configured, resolved at the time of the check, and of the kind `want` names. The path is kept as resolved,
 * not as its real path, so the checks that read it later see it inside the same roots.
 */
export const confinedPath = (
  input: string,
  roots: ReadonlyArray<string>,
  want: Want = "file",
  secrets: ReadonlyArray<string> = [],
): Effect.Effect<string, MockRefused> =>
  Effect.gen(function* () {
    const name = pathName(input) || input.trim();
    const target = yield* resolveScopedIn(input, roots).pipe(
      Effect.mapError((error) =>
        error._tag === "NotFound"
          ? refuse(`${name} doesn't exist`)
          : refuse(
              `${name} is outside this thread's folders: show pictures and mocks from its own worktree or repo, or the shared folder`,
            ),
      ),
    );
    const real = yield* Effect.tryPromise({
      try: () => realPath(target),
      catch: () => refuse(`${name} doesn't exist`),
    });
    const secretNow = yield* secretPlacesNow(secrets);
    const physical = yield* Effect.promise(() => physicalPathAsync(resolve(target)));
    if (
      isCredentialPath(target) ||
      isCredentialPath(real) ||
      [resolve(target), physical, real].some((spelled) => insideSecret(spelled, secretNow))
    ) {
      return yield* refuse(`${name} may hold credentials`);
    }
    const info = yield* Effect.tryPromise({
      try: () => stat(real, { bigint: true }),
      catch: () => refuse(`${name} doesn't exist`),
    });
    if (yield* isSecretFile(info, secrets)) return yield* refuse(`${name} may hold credentials`);
    if (want === "file" && !info.isFile()) return yield* refuse(`${name} isn't a file`);
    if (want === "dir" && !info.isDirectory()) return yield* refuse(`${name} isn't a folder`);
    return target;
  });

/** How a question's paths are made ones this machine reads: `confinedPath`, or `placedPath`. */
export type PlacePath = (path: string, want?: Want) => Effect.Effect<string, MockRefused>;

/** `confinedPath` over `roots`, as a `PlacePath`. */
export const inRoots =
  (roots: ReadonlyArray<string>, secrets: ReadonlyArray<string> = []): PlacePath =>
  (path, want) =>
    confinedPath(path, roots, want, secrets);

const placeTarget = (target: string, place: PlacePath) => {
  const { path, board } = splitPreviewTarget(target);
  return place(path).pipe(Effect.map((page) => joinPreviewTarget(page, board)));
};

const given = (value: string | undefined): string | undefined =>
  value === undefined || value.trim() === "" ? undefined : value.trim();

/**
 * A question's options, mock and references with every path placed by `place` (confined to the
 * asking thread's folders, or brought from its machine) and made absolute, for `ask_user` and
 * `ask_question`; a path of the wrong kind or outside them refuses the question. A link is kept as
 * given. What was left out stays out, and an empty `mock` or `refs` stays empty, which takes it
 * away.
 */
export const confineQuestionVisuals = <
  I extends {
    readonly options?: ReadonlyArray<QuestionChoice> | undefined;
    readonly mock?: string | undefined;
    readonly refs?: ReadonlyArray<string> | undefined;
  },
>(
  input: I,
  place: PlacePath,
): Effect.Effect<I, MockRefused> =>
  Effect.gen(function* () {
    const problem = visualsProblem(input.options ?? [], input.mock) ?? refsProblem(input.refs);
    if (problem !== undefined) return yield* refuse(problem);
    const options =
      input.options === undefined
        ? undefined
        : yield* Effect.forEach(input.options, (option) =>
            Effect.gen(function* () {
              const { image: _image, preview: _preview, ...rest } = option;
              const image = given(option.image);
              const preview = given(option.preview);
              return {
                ...rest,
                ...(image === undefined ? {} : { image: yield* place(image) }),
                ...(preview === undefined ? {} : { preview: yield* placeTarget(preview, place) }),
              };
            }),
          );
    const mock = given(input.mock);
    const refs =
      input.refs === undefined
        ? undefined
        : yield* Effect.forEach(input.refs, (raw) => {
            const ref = raw.trim();
            const kind = refKind(ref);
            return kind === "url"
              ? Effect.succeed(ref)
              : kind === "page"
                ? placeTarget(ref, place)
                : place(ref);
          });
    return {
      ...input,
      ...(options === undefined ? {} : { options }),
      ...(input.mock === undefined
        ? {}
        : { mock: mock === undefined ? "" : yield* placeTarget(mock, place) }),
      ...(refs === undefined ? {} : { refs: [...new Set(refs)] }),
    };
  });

const readCheckedRecord = (
  path: string,
  roots: ReadonlyArray<string>,
  secrets: ReadonlyArray<string>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { handle } = yield* openInRoots(path, roots, secrets);
      const bytes = yield* Effect.promise(() => readUpTo(handle, RECORD_MAX_BYTES + 1));
      return bytes.length > RECORD_MAX_BYTES ? undefined : bytes.toString("utf8");
    }),
  ).pipe(Effect.orElseSucceed(() => undefined));

const shotNames = (folder: string) =>
  Effect.promise(() =>
    readdir(join(folder, MOCK_SHOTS), { withFileTypes: true }).then(
      (entries) => entries.filter((entry) => entry.isFile()).map((entry) => entry.name),
      () => [] as string[],
    ),
  );

const optional = (path: string, roots: ReadonlyArray<string>, secrets: ReadonlyArray<string>) =>
  confinedPath(path, roots, "file", secrets).pipe(
    Effect.map((confined): string | undefined => confined),
    Effect.orElseSucceed(() => undefined),
  );

/**
 * `show_mock`'s card for the mock `input` names: its `mock.json`, its folder, or one of its version
 * pages, inside `roots`. The card shows the version asked for, else the page given, else the
 * current version, with a direction per entry of the record's `directions` or, without them, per
 * name in `shots/`, dark and light paired. Every path on it is confined; a shot that isn't is left
 * off rather than refusing the card.
 */
export const mockCard = (
  input: string,
  roots: ReadonlyArray<string>,
  version?: number,
  secrets: ReadonlyArray<string> = [],
): Effect.Effect<MockCardData, MockRefused> =>
  Effect.gen(function* () {
    const trimmed = splitPreviewTarget(input).path;
    const kind = mockRefKind(trimmed);
    const folder =
      kind === undefined
        ? yield* confinedPath(trimmed, roots, "dir", secrets)
        : dirname(yield* confinedPath(trimmed, roots, "file", secrets));
    const recordPath = yield* optional(join(folder, MOCK_RECORD), roots, secrets);
    const content =
      recordPath === undefined ? undefined : yield* readCheckedRecord(recordPath, roots, secrets);
    const record = content === undefined ? undefined : parseMockRecord(content);
    if (kind === "record" && record === undefined) {
      return yield* refuse(`${MOCK_RECORD} in ${pathName(folder)} isn't readable JSON`);
    }
    const versions = record?.versions ?? [];
    const asked = version === undefined ? undefined : versions.find((each) => each.n === version);
    if (version !== undefined && asked === undefined) {
      return yield* refuse(`${pathName(folder)} has no version ${version} in its ${MOCK_RECORD}`);
    }
    const pageGiven = kind === "page" ? trimmed : undefined;
    const pageFile =
      asked?.file ??
      (pageGiven === undefined
        ? (versions.find((each) => each.n === record?.current) ?? versions.at(-1))?.file
        : undefined);
    const page =
      pageFile === undefined
        ? pageGiven === undefined
          ? undefined
          : yield* confinedPath(pageGiven, roots, "file", secrets)
        : yield* confinedPath(join(folder, pageFile), roots, "file", secrets);
    if (page === undefined || !isMockPagePath(page)) {
      return yield* refuse(
        `${pathName(folder)} has no version page to open: give its ${MOCK_RECORD} versions, or a page`,
      );
    }
    const shown = versions.find((each) => join(folder, each.file) === page)?.n;

    const named = record?.directions;
    const planned: Array<{
      name: string;
      board?: string | undefined;
      shots: Record<string, string>;
    }> =
      named === undefined
        ? directionsFromShots(yield* shotNames(folder)).map((direction) => ({
            name: direction.name,
            shots: Object.fromEntries(
              Object.entries(direction.shots).map(([theme, name]) => [
                theme,
                join(folder, MOCK_SHOTS, name),
              ]),
            ),
          }))
        : named.slice(0, MOCK_DIRECTIONS_MAX).map((direction) => ({
            name: direction.name,
            board: direction.board,
            shots: Object.fromEntries(
              Object.entries(direction.shots).map(([theme, path]) => [theme, join(folder, path)]),
            ),
          }));
    const directions: MockDirection[] = [];
    for (const direction of planned) {
      const shots: { dark?: string; light?: string } = {};
      for (const theme of ["dark", "light"] as const) {
        const path = direction.shots[theme];
        if (path === undefined || !isMockImagePath(path)) continue;
        const confined = yield* optional(path, roots, secrets);
        if (confined !== undefined) shots[theme] = confined;
      }
      directions.push({
        name: direction.name,
        ...(direction.board === undefined ? {} : { board: direction.board }),
        shots,
      });
    }
    return {
      title: record?.title ?? pathName(folder),
      ...(record?.slug === undefined ? {} : { slug: record.slug }),
      ...(record?.status === undefined ? {} : { status: record.status }),
      ...(shown === undefined ? {} : { version: shown }),
      ...(record?.approved === undefined ? {} : { approved: record.approved }),
      page,
      ...(recordPath === undefined || record === undefined ? {} : { record: recordPath }),
      directions,
    };
  });
