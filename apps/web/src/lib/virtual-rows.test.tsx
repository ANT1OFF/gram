// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  revealVirtualRow,
  virtualCurrent,
  virtualLists,
  virtualRowOf,
  VirtualRows,
} from "./virtual-rows";

const ROW = 28;
const VIEW = 300;
const items = Array.from({ length: 200 }, (_, i) => `row-${i}`);

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** 200 rows in a 300 px scroller, each 28 px tall; happy-dom lays nothing out itself. */
const renderList = (current = -1, retainedKeys: ReadonlySet<string> = new Set()) => {
  const view = render(
    <div data-testid="scroller" style={{ overflowY: "auto", height: VIEW }}>
      <h2>Above</h2>
      <VirtualRows
        items={items}
        rowKey={(item) => item}
        estimate={ROW}
        gap={1}
        current={current}
        retainedKeys={retainedKeys}
      >
        {(item) => (
          <button type="button" data-row={item}>
            {item}
          </button>
        )}
      </VirtualRows>
    </div>,
  );
  const scroller = view.getByTestId("scroller");
  const list = scroller.querySelector<HTMLElement>("[data-virtual-list]")!;
  return { ...view, scroller, list };
};

const drawn = (list: HTMLElement) =>
  [...list.querySelectorAll<HTMLElement>("[data-row]")].map((row) => row.dataset["row"]);

const scrollTo = async (scroller: HTMLElement, top: number) => {
  await act(async () => {
    scroller.scrollTop = top;
    scroller.dispatchEvent(new Event("scroll"));
    await nextFrame();
  });
};

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(VIEW);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(240);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(ROW);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(240);
  // As tall as the heading and every row, which the virtualizer clamps its scrolls to.
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(ROW + items.length * 29);
  // A browser's scrollTo moves the offset and says so with a scroll event; happy-dom's doesn't.
  vi.spyOn(HTMLElement.prototype, "scrollTo").mockImplementation(function (
    this: HTMLElement,
    options?: ScrollToOptions | number,
  ) {
    if (typeof options === "object" && options.top !== undefined) this.scrollTop = options.top;
    this.dispatchEvent(new Event("scroll"));
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("VirtualRows", () => {
  it.each([
    { userScroll: false, remeasure: false },
    { userScroll: true, remeasure: false },
    { userScroll: false, remeasure: true },
  ])(
    "anchors consecutive growth across queued events (user scroll: $userScroll, row resize: $remeasure)",
    async ({ userScroll, remeasure }) => {
      let offset = 100;
      const observers: {
        callback: ResizeObserverCallback;
        targets: Set<Element>;
      }[] = [];
      vi.stubGlobal(
        "ResizeObserver",
        class {
          targets = new Set<Element>();
          constructor(callback: ResizeObserverCallback) {
            observers.push({ callback, targets: this.targets });
          }
          observe(target: Element) {
            this.targets.add(target);
          }
          unobserve(target: Element) {
            this.targets.delete(target);
          }
          disconnect() {
            this.targets.clear();
          }
        },
      );
      vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
        new DOMRect(),
      ] as unknown as DOMRectList);
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
        this: HTMLElement,
      ) {
        return new DOMRect(
          0,
          this.hasAttribute("data-virtual-list") ? offset - this.parentElement!.scrollTop : 0,
          240,
          ROW,
        );
      });
      if (remeasure) {
        // Native scroll writes are synchronous, but their scroll event arrives in a later frame.
        vi.spyOn(HTMLElement.prototype, "scrollTo").mockImplementation(function (
          this: HTMLElement,
          options?: ScrollToOptions | number,
        ) {
          if (typeof options === "object" && options.top !== undefined)
            this.scrollTop = options.top;
        });
      }
      const { scroller, list } = renderList();
      const resize = () => {
        for (const observer of observers) {
          if (observer.targets.has(list)) observer.callback([], {} as ResizeObserver);
        }
      };
      await scrollTo(scroller, 1000);
      act(() => {
        offset += 40;
        resize();
      });
      expect(scroller.scrollTop).toBe(1040);
      if (remeasure) {
        // A late row measurement must not overwrite the compensation with a stale offset.
        const row = list.querySelector<HTMLElement>("[data-index]")!;
        const size = { blockSize: ROW + 1, inlineSize: 240 };
        act(() => {
          for (const observer of observers) {
            if (observer.targets.has(row))
              observer.callback(
                [
                  {
                    target: row,
                    borderBoxSize: [size],
                    contentBoxSize: [size],
                    devicePixelContentBoxSize: [size],
                    contentRect: new DOMRect(0, 0, 240, ROW + 1),
                  },
                ],
                {} as ResizeObserver,
              );
          }
        });
        expect(scroller.scrollTop).toBe(1041);
      }
      act(() => {
        // The next section grows before the first compensation's scroll event is delivered.
        // A real user scroll between changes still establishes a new viewport position.
        if (userScroll) {
          scroller.scrollTop += 100;
          scroller.dispatchEvent(new Event("scroll"));
        }
        offset += 34;
        scroller.dispatchEvent(new Event("scroll"));
        resize();
      });
      expect(scroller.scrollTop).toBe((userScroll ? 1174 : 1074) + (remeasure ? 1 : 0));
    },
  );

  it("draws the rows in view and a few more, not all of them", () => {
    const { list } = renderList();
    const rows = drawn(list);
    expect(rows[0]).toBe("row-0");
    expect(rows.length).toBeGreaterThan(VIEW / ROW);
    expect(rows.length).toBeLessThan(30);
    // As tall as every row and the pixel between each.
    expect(list.style.height).toBe(`${items.length * ROW + (items.length - 1)}px`);
  });

  it("keeps the focused row drawn when it scrolls far away", async () => {
    const { list, scroller } = renderList();
    const row = list.querySelector<HTMLElement>('[data-row="row-2"]')!;
    act(() => row.focus());
    await scrollTo(scroller, 150 * (ROW + 1));
    const rows = drawn(list);
    expect(rows).toContain("row-150");
    expect(rows).toContain("row-2");
    expect(row.isConnected).toBe(true);
    expect(document.activeElement).toBe(row);
    // Its wrapper still says where it stands, for the arrows to go on from.
    const at = virtualRowOf(row);
    expect(at?.list).toBe(list);
    expect([at?.index, at?.count]).toEqual([2, items.length]);
  });

  it("reveals a row by its index, and knows its current one", async () => {
    const { list, container } = renderList(180);
    expect(virtualLists(container)).toEqual([list]);
    expect(virtualCurrent(list)).toBe(180);
    expect(drawn(list)).not.toContain("row-180");
    let row: HTMLElement | null = null;
    await act(async () => {
      row = await revealVirtualRow(list, 180);
    });
    expect(row).not.toBeNull();
    expect(row!.querySelector("[data-row]")?.textContent).toBe("row-180");
  });

  it("keeps every retained row mounted after another row takes focus", async () => {
    const { list, scroller } = renderList(-1, new Set(["row-2", "row-4"]));
    const rows = [2, 4, 6].map((i) => list.querySelector<HTMLElement>(`[data-row="row-${i}"]`)!);
    act(() => rows[2]!.focus());
    await scrollTo(scroller, 150 * (ROW + 1));
    expect(drawn(list)).toEqual(expect.arrayContaining(["row-2", "row-4", "row-6", "row-150"]));
    expect(drawn(list).length).toBeLessThan(35);
    for (const row of rows) expect(row.isConnected).toBe(true);
  });

  it("goes on by Tab to the next row, and back by Shift+Tab, though it wasn't drawn", async () => {
    const { list, scroller } = renderList();
    const row = list.querySelector<HTMLElement>('[data-row="row-2"]')!;
    act(() => row.focus());
    await scrollTo(scroller, 150 * (ROW + 1));
    expect(drawn(list)).not.toContain("row-3");
    await act(async () => {
      fireEvent.keyDown(row, { key: "Tab" });
      await nextFrame();
      await nextFrame();
    });
    expect(document.activeElement?.getAttribute("data-row")).toBe("row-3");
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
      await nextFrame();
    });
    expect(document.activeElement?.getAttribute("data-row")).toBe("row-2");
  });

  it("uses estimateItem for variable-height rows before measurement", () => {
    const varied = Array.from({ length: 10 }, (_, i) => ({
      id: `item-${i}`,
      tall: i % 2 === 0,
    }));
    const { container } = render(
      <div style={{ overflowY: "auto", height: VIEW }}>
        <VirtualRows
          items={varied}
          rowKey={(item) => item.id}
          estimate={ROW}
          estimateItem={(item) => (item.tall ? 200 : 50)}
          overscan={1}
        >
          {(item) => <button data-row={item.id}>{item.id}</button>}
        </VirtualRows>
      </div>,
    );
    const list = container.querySelector<HTMLElement>("[data-virtual-list]")!;
    expect(list.style.height).toBe(`${5 * 200 + 5 * 50}px`);
    expect(drawn(list).length).toBeLessThan(varied.length);
  });
});
