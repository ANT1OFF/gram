import type { WhatsNewItem } from "../index";

export default {
  title: "Queue worker pull requests automatically",
  body: "In your workspace’s Reviews & merging settings, “Merge worker pull requests” is off by default. At full autonomy, turning it on queues a worker’s new primary pull request for merge when you use Create PR on the worker’s own local branch, subject to the usual checks, reviews and holds.",
} satisfies WhatsNewItem;
