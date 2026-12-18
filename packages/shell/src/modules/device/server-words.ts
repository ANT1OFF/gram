import { displayCommand } from "@gram/contracts";

/**
 * A server's own words on one line, as a dialog the shell draws shows them: codes nobody could
 * see (bidirectional, zero-width, control) drawn as their codes and line breaks as spaces, so the
 * words can't reorder or add to the dialog's own. Whether they had such codes, or letters outside
 * ASCII that may be look-alikes, is said beside them.
 */
export const serverWords = (text: string): { readonly text: string; readonly unusual: boolean } => {
  const display = displayCommand(text);
  return {
    text: display.pieces
      .map((piece) => (piece.kind === "newline" ? " " : piece.text))
      .join("")
      .replace(/\s+/g, " ")
      .trim(),
    unusual: display.hidden || display.nonAscii,
  };
};
