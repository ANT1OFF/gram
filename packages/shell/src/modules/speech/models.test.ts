import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SPEECH_MODELS } from "./manifest.ts";
import { readOnlySpeechModels } from "./models.ts";

describe("read-only speech models", () => {
  let dataDir: string;
  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "gram-speech-ro-"));
  });
  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it("reports a missing model as not installed, and writes nothing", async () => {
    const id = SPEECH_MODELS[0]!.id;
    const answer = await readOnlySpeechModels(dataDir).status(id);
    expect(answer.ok && answer.status.installed).toBeUndefined();
    expect(answer.ok && answer.status.install).toEqual({ state: "idle" });
    expect(await readdir(dataDir)).toEqual([]);
  });

  it("refuses to fetch or remove, leaving that to the app", async () => {
    const models = readOnlySpeechModels(dataDir);
    const id = SPEECH_MODELS[0]!.id;
    for (const answer of [await models.install(id), await models.remove(id)])
      expect(answer).toMatchObject({
        ok: false,
        error: { reason: "unavailable" },
      });
    expect(await readdir(dataDir)).toEqual([]);
  });

  it("refuses a model it doesn't know", async () => {
    expect(await readOnlySpeechModels(dataDir).status("../../etc")).toMatchObject({ ok: false });
  });
});
