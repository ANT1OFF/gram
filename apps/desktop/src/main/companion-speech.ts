import { join } from "node:path";
import { createInterface } from "node:readline";

import { MessageChannelMain, shell, systemPreferences, utilityProcess } from "electron";

import { defaultDataDir } from "@gram/server/logging";
import { nodeTimers } from "@gram/shell/core";
import type { ShellIpc } from "@gram/shell/modules/ipc";
import {
  createSpeechHost,
  installSpeech,
  readOnlySpeechModels,
  resolveAccurateModels,
  resolveSpeechModel,
} from "@gram/shell/modules/speech";

type Log = (message: string, error?: unknown) => void;

/**
 * The companion's own speech: in a process of its own (Linux), it can't reach the app's speech
 * process, so it runs one of its own on the models the app installed, and only reads them. Fetching
 * or removing a model stays the app's, in Settings. Its speech process idles out as the app's does.
 */
export function installCompanionSpeech(ipc: ShellIpc, log: Log) {
  const dataDir = defaultDataDir();
  const host = createSpeechHost({
    fork: () => {
      const child = utilityProcess.fork(join(__dirname, "../speech/speech.js"), [], {
        serviceName: "gram-companion-speech",
        stdio: "pipe",
      });
      for (const stream of [child.stdout, child.stderr])
        if (stream) createInterface({ input: stream }).on("line", (line) => log(`speech: ${line}`));
      return child;
    },
    channel: () => new MessageChannelMain(),
    resolveModel: (modelId) => resolveSpeechModel(dataDir, modelId),
    resolveAccurate: () => resolveAccurateModels(dataDir),
    ...nodeTimers(),
    log: (_fields, message) => log(`speech: ${message}`),
  });
  installSpeech(ipc, {
    host,
    models: Promise.resolve(readOnlySpeechModels(dataDir)),
    media: systemPreferences,
    platform: process.platform,
    openExternal: (url) => shell.openExternal(url),
  });
  return { shutdown: () => host.shutdown() };
}
