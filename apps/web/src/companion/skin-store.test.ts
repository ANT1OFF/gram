// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  localStorage.clear();
  vi.resetModules();
});

it("keeps the skins a person made before the store's second version, and wears the one they wore", async () => {
  const { PEBBLE } = await import("./companion-skin");
  const mine = { ...PEBBLE, id: "mine", name: "Mine" };
  localStorage.setItem(
    "gram.companion-skins",
    JSON.stringify({ state: { chosen: "mine", own: [mine] }, version: 1 }),
  );
  vi.resetModules();
  const { useCompanionSkins } = await import("./skin-store");
  const { useCompanion } = await import("./companion-store");
  expect(useCompanionSkins.getState().own.map((skin) => skin.id)).toEqual(["mine"]);
  expect(useCompanion.getState().skin).toBe("mine");
});
