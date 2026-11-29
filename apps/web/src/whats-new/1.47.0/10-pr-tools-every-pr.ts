import type { WhatsNewItem } from "../index";

export default {
  title: "The PR tools work on every pull request a thread follows",
  body: "A thread that follows several pull requests, one per repo say, can watch reviews and checks, run the local check and merge when ready on each of them, not only on its main one.",
} satisfies WhatsNewItem;
