import type { WhatsNewItem } from "../index";

export default {
  title: "Check whether a worker can push after a move",
  body: "Before moving a worker with an open pull request, Gram checks whether it can push to the same branch from the new machine. If it can’t, Gram explains what needs to change before it starts the machine.",
} satisfies WhatsNewItem;
