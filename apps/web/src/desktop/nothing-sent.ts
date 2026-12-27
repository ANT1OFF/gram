import { notify } from "@/stores/notify";

/** Says that an answer given outside the window went nowhere, since its ask changed meanwhile. */
export const sayNothingSent = () =>
  notify("info", "Nothing sent", "That ask changed or was answered. Open Gram to see it.");
