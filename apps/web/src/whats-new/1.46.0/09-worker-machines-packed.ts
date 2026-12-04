import type { WhatsNewItem } from "../index";

export default {
  title: "Hosted worker machines fill before new ones start",
  body: "A worker that has finished, or rests with nothing pending, gives its place on a shared machine back at once, so the next worker can take it. When every shared machine is full, a new one starts instead of the spawn being refused, and a refusal names the machines that still have room. A machine that has been offline for more than a day leaves the machine lists.",
} satisfies WhatsNewItem;
