import type { WhatsNewItem } from "../index";

export default {
  title: "A thread across repos shows each repo's pull request and files",
  body: "When a thread works in more than one repo, its sidebar chips name each repo, the PR tab becomes PRs with a section per repo, and Files lists each repo's tree with its branch. When one pull request must merge before another, the PR tab says which waits for which. Each repo's own agent rules now reach the thread's session too. Diff, Undo and rewind still cover the first repo only, and say so.",
} satisfies WhatsNewItem;
