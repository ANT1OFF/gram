// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkerMachinesRow } from "./worker-machines-row";

afterEach(cleanup);

it("offers two machine choices and leaves a previous orchestrator choice alone", () => {
  const onChange = vi.fn();
  const props = { fixed: false, disabled: false, onChange };
  const view = render(<WorkerMachinesRow {...props} value="orchestrator" />);
  expect(screen.getAllByRole("radio", { checked: false })).toHaveLength(2);
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: "Together" }));
  expect(onChange).toHaveBeenCalledWith("shared");
  view.rerender(<WorkerMachinesRow {...props} value="shared" />);
  expect(screen.getByRole("radio", { checked: true, name: "Together" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "One each" }));
  expect(onChange).toHaveBeenLastCalledWith("dedicated");
});

it("shows the required mode without an editable choice", () => {
  render(<WorkerMachinesRow value="dedicated" fixed disabled={false} onChange={vi.fn()} />);
  expect(screen.queryByRole("radiogroup")).toBeNull();
  expect(screen.getByText("One each")).toBeTruthy();
});
