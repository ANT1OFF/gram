import type { WhatsNewItem } from "../index";

export default {
  title: "Let workers wait for a build",
  body: "On Mac and Linux, a worker can start a local job and end its turn while the job runs. Gram wakes the worker with the result when the job finishes.",
} satisfies WhatsNewItem;
