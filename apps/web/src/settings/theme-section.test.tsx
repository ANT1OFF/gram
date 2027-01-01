// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { PaletteSections } from "./theme-section";

afterEach(cleanup);

it("opens the custom palette editor on demand and closes it without leaving Appearance", async () => {
  render(<PaletteSections />);
  const edit = screen.getByText("Edit colours…");
  expect(screen.queryByLabelText("Background")).toBeNull();

  fireEvent.click(edit);
  expect(await screen.findByLabelText("Background")).toBeTruthy();
  fireEvent.click(screen.getByText("Done editing colours"));
  expect(screen.queryByLabelText("Background")).toBeNull();
  expect(screen.getByText("Edit colours…")).toBe(edit);
});
