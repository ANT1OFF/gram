import type { WhatsNewItem } from "../index";

export default {
  title: "Let workers wait on a joined machine",
  body: "A worker can end its turn while a job runs on its joined machine and wake up with the result. Workers can also wait for a process to exit, a file to appear, a line of text to show up in a log or a lock to open up.",
} satisfies WhatsNewItem;
