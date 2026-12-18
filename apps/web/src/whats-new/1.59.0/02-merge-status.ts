import type { WhatsNewItem } from "../index";

export default {
  title: "See what happened when you turned off automatic merging",
  body: "The board refreshes when Gram removes pull requests from the automatic queue, even if you changed the setting elsewhere. If a merge was already underway or had finished, Gram tells the worker which happened.",
} satisfies WhatsNewItem;
