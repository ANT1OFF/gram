import { posix, win32 } from "node:path";
import { HOST_THREADS_DIR } from "./thread-places.ts";

/** The fewest folders below the root a clone on a host sits at. */
export const CLONE_DEPTH = 3;

/**
 * Whether a folder a host answers with is one Gram records as a thread's: absolute, written
 * plainly (no `.` or `..`), and at least `depth` folders below the root. A host's answer is that
 * machine's word, and a checkout's path decides where the server routes its calls.
 */
export const plausibleFolder = (path: string, depth: number): boolean => {
  if (posix.isAbsolute(path)) {
    const parts = path.split("/").filter((part) => part !== "");
    return parts.length >= depth && !parts.some((part) => part === "." || part === "..");
  }
  if (win32.isAbsolute(path) && /^[A-Za-z]:[\\/]/.test(path)) {
    const parts = path
      .slice(3)
      .split(/[\\/]/)
      .filter((part) => part !== "");
    return parts.length >= depth && !parts.some((part) => part === "." || part === "..");
  }
  return false;
};

/**
 * Whether a host's answer for `threadId`'s own folder is one: plausible, and its clones'
 * `.threads/<thread id>`, never another thread's folder nor one of the machine's broad folders.
 */
export const ownThreadFolder = (path: string, threadId: string): boolean => {
  if (!plausibleFolder(path, CLONE_DEPTH + 1)) return false;
  const parts = path.split(posix.isAbsolute(path) ? "/" : /[\\/]/).filter((part) => part !== "");
  return parts.at(-1) === threadId && parts.at(-2) === HOST_THREADS_DIR;
};
