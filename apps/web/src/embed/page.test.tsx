// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Page } from "./page";

afterEach(cleanup);

const titled = (title: string) => (
  <Page title={title} above={<button>Overview</button>}>
    <input aria-label="Find" />
  </Page>
);

describe("Page", () => {
  it("puts a context line or tabs over the title", () => {
    render(
      <Page title="Ada Lovelace" above={<a href="/members">Members</a>}>
        Rows
      </Page>,
    );
    const above = document.querySelector('[data-slot="page-above"]')!;
    expect(above.textContent).toBe("Members");
    const title = screen.getByRole("heading", { name: "Ada Lovelace" });
    expect(above.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("takes an h2 under the app's own h1, looking the same", () => {
    render(
      <Page title="Limits" headingLevel={2}>
        Rows
      </Page>,
    );
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "Limits" }).className).toContain(
      "text-heading",
    );
  });

  it("keeps what is typed and focused in it when its title changes", () => {
    const { rerender } = render(titled("Loading"));
    const find = screen.getByRole<HTMLInputElement>("textbox", { name: "Find" });
    find.value = "ada";
    const tab = screen.getByRole("button", { name: "Overview" });
    tab.focus();
    rerender(titled("Ada Lovelace"));
    expect(screen.getByRole("heading", { name: "Ada Lovelace" })).toBeDefined();
    expect(screen.getByRole("textbox", { name: "Find" })).toBe(find);
    expect(find.value).toBe("ada");
    expect(document.activeElement).toBe(tab);
  });
});
