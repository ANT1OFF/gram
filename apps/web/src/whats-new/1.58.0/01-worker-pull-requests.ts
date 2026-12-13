import type { WhatsNewItem } from "../index";

export default {
  title: "A record of where a pull request started",
  body: "When you use Create pull request in a delegated worker’s original local worktree, Gram records which worker it came from if it can verify the repository and branch. Your merge settings and approval requirements stay the same.",
} satisfies WhatsNewItem;
