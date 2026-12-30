import type { DesktopSpeech } from "@gram/contracts";

import { useEmbedShell } from "@/embed/store";

import { microphone } from "./capture";

const inAnotherApp = () => {
  const { mounted, voice } = useEmbedShell.getState();
  return mounted || voice !== undefined;
};

/**
 * The speech process this window reaches: the desktop shell's, or the one an app gives a hosted
 * site it shows. The mock API's stand-in counts only on Gram's own page, so an embedding app's
 * preview in a browser has no dictation, as a browser hasn't. Absent in a plain browser.
 */
export const speechBridge = (): DesktopSpeech | undefined =>
  window.gram?.speech ??
  window.gramHostedSite?.speech ??
  (inAnotherApp() ? undefined : window.gramMock?.speechBridge);

/** Whether the window's speech process is one an app gives to a hosted site's page. */
export const onHostedSpeech = (): boolean =>
  window.gram?.speech === undefined && window.gramHostedSite?.speech !== undefined;

const heard = new WeakSet<DesktopSpeech>();

/**
 * Lets the microphone go whenever `speech` says so, for as long as the page lives: with "Keep
 * microphone ready" it can be open with no composer on the page any more.
 */
export const hearLetGo = (speech: DesktopSpeech): void => {
  if (speech.onLetGo === undefined || heard.has(speech)) return;
  heard.add(speech);
  speech.onLetGo(() => microphone.letGo());
};

/** The app as dictation's own sentences name it. */
export const voiceAppName = (): string => useEmbedShell.getState().voice?.app ?? "Gram";
