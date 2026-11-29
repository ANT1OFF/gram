import type { ThreadRelocated } from "@gram/contracts";

const stamp = (epochMs: number) =>
  `${new Date(epochMs).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/**
 * What an agent reads ahead of its next input once its thread was moved to another machine
 * (`Thread.relocated`), in Gram's words: where it runs now, what came with it and what didn't.
 * `path` is its folder now.
 */
export const relocatedText = (relocated: ThreadRelocated, path: string): string => {
  const lines = [
    `Note: this thread was moved from ${relocated.from} to ${relocated.to}, the machine it runs on now. ${relocated.from} is gone for it.`,
    relocated.session === "carried"
      ? "This is the same conversation, resumed there."
      : "Your own conversation didn't come with it, so this is a new session: Gram's summary of the recent turns follows.",
    path === relocated.fromPath
      ? `Your folder is at the same path, ${path}, with what you had committed and what you hadn't.`
      : `Your folder is now ${path} (it was ${relocated.fromPath}), with what you had committed and what you hadn't. Paths you used before are from the old machine.`,
    relocated.sourceGone === true
      ? `${relocated.from} was lost, so your work is as it was last saved${relocated.workSavedAt === undefined ? "" : ` (${stamp(relocated.workSavedAt)})`}: check what is there before you carry on, and redo what is missing.`
      : undefined,
    ...(relocated.omitted ?? []),
    "Run the project's setup again before you build or test, and ask again for anything you had been granted on the old machine (a larger size, access, an always-allow).",
  ];
  return lines.filter((line) => line !== undefined).join("\n");
};
