// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { heldOrder, OrderHeld, useHeldOrder, useOrderHold } from "./order-hold";

const id = (row: { id: string }) => row.id;
const rows = (...ids: string[]) => ids.map((each) => ({ id: each }));

afterEach(cleanup);

describe("heldOrder", () => {
  it("keeps the rows on screen in place, drops the ones that left and adds new ones at the end", () => {
    const shown = rows("a", "b", "c");
    expect(heldOrder(shown, rows("c", "a", "b"), id).map(id)).toEqual(["a", "b", "c"]);
    expect(heldOrder(shown, rows("d", "c", "a"), id).map(id)).toEqual(["a", "c", "d"]);
  });

  it("hands back the list itself when nothing moved", () => {
    const items = rows("a", "b");
    expect(heldOrder(rows("a", "b"), items, id)).toBe(items);
  });
});

function List({ items }: { items: readonly { id: string }[] }) {
  const shown = useHeldOrder(items, id);
  return <span data-testid="order">{shown.map(id).join(",")}</span>;
}

function Sidebar({ items }: { items: readonly { id: string }[] }) {
  const hold = useOrderHold();
  return (
    <div data-testid="lists" {...hold.handlers}>
      <OrderHeld value={hold.store}>
        <List items={items} />
      </OrderHeld>
    </div>
  );
}

const order = () => screen.getByTestId("order").textContent;

describe("useHeldOrder under useOrderHold", () => {
  it("holds the order while the pointer is over the lists and applies it when it leaves", () => {
    const view = render(<Sidebar items={rows("a", "b", "c")} />);
    view.rerender(<Sidebar items={rows("c", "a", "b")} />);
    expect(order()).toBe("c,a,b");

    fireEvent.pointerEnter(screen.getByTestId("lists"), { pointerType: "mouse" });
    view.rerender(<Sidebar items={rows("b", "c", "a")} />);
    expect(order()).toBe("c,a,b");
    view.rerender(<Sidebar items={rows("d", "b", "c")} />);
    expect(order()).toBe("c,b,d");

    fireEvent.pointerLeave(screen.getByTestId("lists"), { pointerType: "mouse" });
    expect(order()).toBe("d,b,c");
  });

  it("doesn't hold for a touch, which has no pointer resting over the list", () => {
    const view = render(<Sidebar items={rows("a", "b")} />);
    fireEvent.pointerEnter(screen.getByTestId("lists"), { pointerType: "touch" });
    view.rerender(<Sidebar items={rows("b", "a")} />);
    expect(order()).toBe("b,a");
  });
});
