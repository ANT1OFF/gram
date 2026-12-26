// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SettingRow } from "./fields";

afterEach(cleanup);

describe("a setting's help", () => {
  it("puts what the line leaves out behind an ⓘ the words describe", () => {
    render(
      <SettingRow
        label="Send with"
        description="Which key sends a message."
        learnMore={<p>Shift+Enter adds a line.</p>}
        htmlFor="send"
      >
        <input id="send" />
      </SettingRow>,
    );
    const trigger = screen.getByTestId("setting-help");
    expect(trigger.getAttribute("tabindex")).toBe("0");
    expect(trigger.getAttribute("data-help-for")).toBe("Send with");
    expect(trigger.getAttribute("aria-label")).toBe("More info");
    const described = document.getElementById(trigger.getAttribute("aria-describedby") ?? "");
    expect(described?.textContent).toBe("Shift+Enter adds a line.");
  });
});
