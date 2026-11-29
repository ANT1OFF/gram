import type { Checkout } from "./domain.ts";

const SEGMENT = /^[A-Za-z0-9._-]+$/;
const HASH = /^[0-9a-f]{16}$/;
const HASH_SUFFIX = "+".length + 16;

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/**
 * The `owner/name` of the repository a checkout's recorded origin names (`Checkout.cloneIdentity`,
 * the JSON tuple the server's `cloneIdentityOf` writes), `undefined` without one or for a path that
 * isn't `owner/name`. What a thread's repositories are told apart and named by, wherever the
 * checkout is: a clone on another machine sits in a folder with a hash suffix, and its git state
 * carries no `origin`.
 */
export const checkoutRepoOf = (checkout: Pick<Checkout, "cloneIdentity">): string | undefined => {
  if (checkout.cloneIdentity === undefined) return undefined;
  const parts = parsed(checkout.cloneIdentity);
  if (!Array.isArray(parts) || parts.length !== 5) return undefined;
  const path: unknown = parts[4];
  if (typeof path !== "string") return undefined;
  const segments = path.split("/").filter((segment) => segment !== "");
  if (segments.length !== 2) return undefined;
  const [owner = "", named = ""] = segments;
  const name = named.endsWith(".git") ? named.slice(0, -".git".length) : named;
  if (!SEGMENT.test(owner) || !SEGMENT.test(name)) return undefined;
  return `${owner}/${name}`;
};

/** `owner/name` compared as GitHub does, without regard to case. */
export const sameRepoName = (a: string | undefined, b: string | undefined): boolean =>
  a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();

/** The name a person knows a checkout's repository by: its recorded origin's, else its folder's. */
export const checkoutRepoName = (checkout: Pick<Checkout, "cloneIdentity" | "repoRoot" | "path">) =>
  checkoutRepoOf(checkout)?.split("/")[1] ?? folderRepoName(checkout.repoRoot ?? checkout.path);

/**
 * A repository's folder name, without the `+<16 hex>` suffix a clone made on another machine is
 * told apart by there (`repos/<host>/<owner>/<name>+<hash>`), which no person should read.
 */
export const folderRepoName = (path: string): string => {
  const base =
    path
      .split(/[\\/]/)
      .filter((segment) => segment !== "")
      .at(-1) ?? path;
  const cut = base.length - HASH_SUFFIX;
  return cut > 0 && base[cut] === "+" && HASH.test(base.slice(cut + 1)) ? base.slice(0, cut) : base;
};
