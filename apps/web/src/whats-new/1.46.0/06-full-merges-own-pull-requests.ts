import type { WhatsNewItem } from "../index";

export default {
  title: "Full merges your own pull requests, whatever their branch",
  body: "With autonomy at Full, a worker or its orchestrator can merge any pull request in the workspace's repositories that your GitHub account or a bot opened, such as a release or dependency update, even from a branch no worker checked out. It still never merges another person's pull request, one from a fork, or one another thread is working on, and your review policy, checks and holds still apply.",
} satisfies WhatsNewItem;
