import type { WhatsNewItem } from "../index";

export default {
  title: "Dictation is on, and fetches its model the first time",
  body: "The mic is in the composer from the start. The first time you dictate, Gram downloads the speech model, with its size and progress in a row under the composer and a Stop that keeps what has arrived, and asks for your microphone only once the model is here. Turn it off with the Voice input switch in Settings.",
} satisfies WhatsNewItem;
