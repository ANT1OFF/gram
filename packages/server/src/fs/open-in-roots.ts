import type { InvalidState, NotFound } from "@gram/contracts";
import { relativeInside, tryRealPath } from "@gram/git";
import * as Effect from "effect/Effect";
import type { FileHandle } from "node:fs/promises";
import type * as Scope from "effect/Scope";
import { sep } from "node:path";
import { openOutside, resolveScopedIn } from "./files.ts";
import { insideSecret, refuseSecretNow, secretPlacesNow } from "./secret-paths.ts";

/**
 * `path` in one of `roots`, opened for reading the way `openOutside` opens: resolved once, the
 * file opened the one checked and never reached through a final link, refused when either name or
 * the name the kernel gives the open file looks like a credential store, or when it is in one of
 * the deployment's `secrets`, as configured and resolved at the time of the check
 * (`refuseSecretNow`). With `noDotFolders`, nothing below a dot folder of its root
 * either: the shared folder's reserved `.gram-` entries and whatever a person hid there.
 */
export const openInRoots = (
  path: string,
  roots: ReadonlyArray<string>,
  secrets: ReadonlyArray<string>,
  options: { readonly noDotFolders?: boolean } = {},
): Effect.Effect<
  { readonly target: string; readonly handle: FileHandle },
  NotFound | InvalidState,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const target = yield* resolveScopedIn(path, roots);
    const realRoots = (yield* Effect.promise(() => Promise.all(roots.map(tryRealPath)))).filter(
      (root): root is string => root !== undefined,
    );
    const now = yield* secretPlacesNow(secrets);
    const allowed = (real: string) =>
      !insideSecret(real, now) &&
      realRoots.some((root) => {
        const rel = relativeInside(root, real);
        return (
          rel !== undefined &&
          rel !== "" &&
          !(options.noDotFolders === true && rel.split(sep).some((part) => part.startsWith(".")))
        );
      });
    const handle = yield* openOutside(target, {}, allowed, { regularFile: true });
    yield* refuseSecretNow(handle, target, secrets);
    return { target, handle };
  });
