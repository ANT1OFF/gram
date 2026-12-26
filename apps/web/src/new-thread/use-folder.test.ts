import { expect, it } from "vitest";

import { openingFolder } from "./use-folder";

const projects = [{ root: "/srv/api" }, { root: "/srv/web" }];

it("opens on what was picked, else the default, else the project used last", () => {
  expect(openingFolder("/picked", "~", projects, false)).toBe("/picked");
  expect(openingFolder(undefined, "~", projects, false)).toBe("~");
  expect(openingFolder(undefined, undefined, projects, false)).toBe("/srv/api");
});

it("passes over a default a headless server has no project for", () => {
  expect(openingFolder(undefined, "~", projects, true)).toBe("/srv/api");
  expect(openingFolder(undefined, "/srv/web", projects, true)).toBe("/srv/web");
  expect(openingFolder(undefined, "~", [], true)).toBe("");
});
