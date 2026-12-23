import type { AdditionalPermissionProfile } from "./protocol/v2/AdditionalPermissionProfile.ts";

type Fields = Record<string, unknown>;

/** What a permission profile gives in plain words, or `undefined` when a part of it has none. */
export type ExtraPermissions = readonly string[] | undefined;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const given = (value: unknown): boolean => value !== undefined && value !== null;

const onlyHas = (fields: Fields, known: readonly string[]): boolean =>
  Object.keys(fields).every((key) => known.includes(key) || !given(fields[key]));

const quoted = (path: unknown): string | undefined =>
  typeof path === "string" && path.trim() !== "" ? JSON.stringify(path) : undefined;

const under = (place: string, subpath: unknown): string | undefined => {
  if (!given(subpath)) return place;
  const inside = quoted(subpath);
  return inside === undefined ? undefined : `${inside} in ${place}`;
};

const specialPlace = (value: unknown): string | undefined => {
  if (!isFields(value) || !onlyHas(value, ["kind", "subpath"])) return undefined;
  const { kind, subpath } = value;
  if (kind === "project_roots") return under("the project's folders", subpath);
  if (given(subpath)) return undefined;
  if (kind === "root") return "every file on the machine";
  if (kind === "minimal") return "the system's basic files";
  if (kind === "tmpdir") return "the temporary folder";
  return kind === "slash_tmp" ? quoted("/tmp") : undefined;
};

const placeOf = (path: unknown): string | undefined => {
  if (!isFields(path)) return undefined;
  if (path["type"] === "path" && onlyHas(path, ["type", "path"])) return quoted(path["path"]);
  if (path["type"] === "special" && onlyHas(path, ["type", "value"]))
    return specialPlace(path["value"]);
  if (path["type"] !== "glob_pattern" || !onlyHas(path, ["type", "pattern"])) return undefined;
  const pattern = quoted(path["pattern"]);
  return pattern === undefined ? undefined : `files matching ${pattern}`;
};

const ACCESS = { read: "Lets it read", write: "Lets it change", deny: "Keeps it out of" } as const;
type Access = keyof typeof ACCESS;

const isAccess = (value: unknown): value is Access =>
  typeof value === "string" && Object.hasOwn(ACCESS, value);

const fileWords = (files: unknown): ExtraPermissions => {
  if (!given(files)) return [];
  if (!isFields(files) || !onlyHas(files, ["read", "write", "entries", "globScanMaxDepth"]))
    return undefined;
  const places = { read: new Set<string>(), write: new Set<string>(), deny: new Set<string>() };
  for (const access of ["read", "write"] as const) {
    const paths = files[access] ?? [];
    if (!Array.isArray(paths)) return undefined;
    for (const path of paths) {
      const place = quoted(path);
      if (place === undefined) return undefined;
      places[access].add(place);
    }
  }
  const entries = files["entries"] ?? [];
  if (!Array.isArray(entries)) return undefined;
  for (const entry of entries) {
    if (!isFields(entry) || !onlyHas(entry, ["path", "access"])) return undefined;
    const place = placeOf(entry["path"]);
    if (place === undefined || !isAccess(entry["access"])) return undefined;
    places[entry["access"]].add(place);
  }
  return (["write", "read", "deny"] as const).flatMap((access) =>
    places[access].size === 0 ? [] : [`${ACCESS[access]} ${[...places[access]].join(", ")}.`],
  );
};

const networkWords = (network: unknown): ExtraPermissions => {
  if (!given(network)) return [];
  if (!isFields(network) || !onlyHas(network, ["enabled"])) return undefined;
  const enabled = network["enabled"];
  if (enabled === true) return ["Lets it use the internet, any address."];
  return enabled === false || !given(enabled) ? [] : undefined;
};

/** `profile` in plain words. It is read as unknown data: a newer Codex can send more than its type. */
export const extraPermissions = (
  profile: AdditionalPermissionProfile | null | undefined,
): ExtraPermissions => {
  const value: unknown = profile;
  if (!given(value)) return [];
  if (!isFields(value) || !onlyHas(value, ["network", "fileSystem"])) return undefined;
  const network = networkWords(value["network"]);
  const files = fileWords(value["fileSystem"]);
  return network === undefined || files === undefined ? undefined : [...network, ...files];
};
