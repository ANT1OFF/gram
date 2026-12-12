/**
 * The words a `move_worker` card and its notices may show of values that aren't Gram's own fixed
 * text. Each is shown only when it is plain, so none can add words of its own to the card;
 * otherwise a fixed stand-in says plainly that it isn't shown.
 */

/** A pull request's `owner/name`, as GitHub names them, or "another repository". */
export const shownRepo = (repo: string) =>
  /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repo) ? repo : "another repository";

/**
 * A folder of this computer's: its path when it has only ASCII letters, digits, spaces and
 * `. _ ~ : / \ -` (a git branch, from which Gram names a worktree's folder, can hold no space,
 * colon or backslash), else a stand-in that says it isn't shown.
 */
export const shownPath = (path: string) =>
  /^[A-Za-z0-9._~:/\\ -]{1,400}$/.test(path)
    ? path
    : "(a folder whose path has characters this card doesn't show)";

/** A machine's name, when it is "this computer" or plain, else `otherwise`. */
export const shownMachine = (name: string, otherwise: string) =>
  name === "this computer" || /^[A-Za-z0-9._-]{1,64}$/.test(name) ? name : otherwise;
