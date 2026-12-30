/**
 * The ask's page: drawn from data the main process hands it, as text and nothing else.
 * It has no bridge. Its answer is its title, `gram-ask:<show>:<answer>:<n>`, which the main
 * process reads from these web contents alone, so no other page can answer for it.
 * Allow, like each longer yes beside it, takes a pointer click, and only once the content has been on screen for a full second;
 * any new content, the ask moving or changing size, or it going out of sight or losing focus,
 * re-arms that second. The pointer must also have moved since, and pressed on Allow after it, so a
 * steady click on a spot the ask then appears under counts for nothing. By keyboard it takes Enter or
 * Space, pressed anew once that second is over, on the button that has the focus: the app alone moves
 * the focus into the ask, by a shortcut the person presses, and it starts on none of the buttons. One that is off keeps its
 * place in the Tab order, so the same keys always reach the same button. They also stay off until
 * the ends of the command and of the rest have been in sight, at the size the ask has now. The main
 * process checks the second again.
 */

export const ASK_TITLE_PREFIX = "gram-ask:";
/** How the page says how tall its content wants to be, as its width or its Details change. */
export const ASK_SIZE_PREFIX = "gram-ask-size:";
/** How long an ask's content is on screen before it can be allowed. */
export const ASK_ARM_MS = 1000;

export interface AskColors {
  readonly background: string;
  readonly foreground: string;
  readonly muted: string;
  readonly border: string;
  readonly accent: string;
  readonly onAccent: string;
  readonly warning: string;
  /** Behind the command. */
  readonly fill: string;
  /** The ask's own edge, which says that it waits on the person. */
  readonly edge: string;
}

const script = `
(() => {
  let current = "";
  let shownAt = 0;
  let count = 0;
  let armed = false;
  let commandRead = false;
  let restRead = false;
  let moved = false;
  let pressed = null;
  let timer = 0;
  const $ = (id) => document.getElementById(id);
  const answer = (kind) => {
    count += 1;
    document.title = "${ASK_TITLE_PREFIX}" + current + ":" + kind + ":" + count;
  };
  const text = (tag, className, value) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = value;
    return node;
  };
  const drawn = (display, oneLine) => {
    const box = document.createDocumentFragment();
    for (const piece of display.pieces) {
      if (piece.kind === "newline") {
        box.appendChild(text("span", "nl", "\\u21b5"));
        if (!oneLine) box.appendChild(document.createElement("br"));
      } else box.appendChild(text("span", piece.kind === "escape" ? "esc" : "", piece.text));
    }
    return box;
  };
  const rows = (items) =>
    items.map((item) => {
      const row = text("div", "row", "");
      row.appendChild(text("span", "label", item.label));
      const value = text("span", "value", "");
      value.appendChild(drawn(item.display, true));
      row.appendChild(value);
      return row;
    });
  const fill = (id, children) => {
    $(id).replaceChildren(...children);
    const section = $(id).closest("[data-section]");
    if (section) section.hidden = children.length === 0;
  };
  const line = (id, value) => {
    $(id).textContent = value;
    const section = $(id).closest("[data-section]");
    if (section) section.hidden = value === "";
  };
  const yeses = () => [$("allow"), ...$("choices").children];
  const enable = (on) => {
    for (const button of yeses()) button.setAttribute("aria-disabled", String(!on));
  };
  const atEnd = (box) => box.scrollHeight - box.scrollTop - box.clientHeight < 4;
  const ready = () => armed && commandRead && restRead;
  const read = () => {
    commandRead ||= atEnd($("target"));
    restRead ||= atEnd($("content"));
    $("more").hidden = document.body.dataset.state !== "asking" || (commandRead && restRead);
    enable(ready());
  };
  const unread = () => {
    commandRead = false;
    restRead = false;
  };
  const disarm = () => {
    armed = false;
    moved = false;
    pressed = null;
    clearTimeout(timer);
    enable(false);
  };
  const arm = () => {
    disarm();
    shownAt = performance.now();
    timer = setTimeout(() => {
      if (document.visibilityState !== "visible") return;
      armed = true;
      read();
    }, ${ASK_ARM_MS});
  };
  const natural = () => {
    return Math.ceil($("content").scrollHeight + $("actions").offsetHeight + 2);
  };
  window.showAsk = (id, view) => {
    current = id;
    document.body.dataset.state = "asking";
    $("details").open = false;
    $("heading").textContent = view.heading;
    line("body", view.body ?? "");
    line("server", view.server);
    line("folder", view.folderPath);
    line("grant", view.grantLine);
    fill("where", view.where ? [drawn(view.where, true)] : []);
    fill("warnings", view.warnings.map((each) => text("li", "", each)));
    const touches = view.kind === "exec";
    line("touches", touches ? view.notable.map((each) => each.replace(/[.]$/, "") + ".").join(" ") : "");
    fill("notable", touches ? [] : view.notable.map((each) => text("li", "", each)));
    fill("agent", view.agentSays ? ["\u201c", drawn(view.agentSays, true), "\u201d"] : []);
    fill("facts", view.facts.map((each) => text("li", "", each)));
    fill("says", rows(view.says.filter((item) => !item.behind)));
    fill("says-more", rows(view.says.filter((item) => item.behind)));
    $("details").hidden = view.server === "";
    $("target").setAttribute("aria-label", view.targetLabel);
    fill("target", view.target.pieces.length ? [drawn(view.target)] : []);
    $("target").scrollTop = 0;
    $("content").scrollTop = 0;
    line("size", view.size ?? "");
    $("allow").textContent = view.allowLabel;
    $("refuse").textContent = view.refuseLabel;
    $("choices").replaceChildren(...(view.choices ?? []).map(choice));
    $("choices").hidden = !view.choices?.length;
    $("status").textContent = "";
    $("refuse").hidden = false;
    $("allow").hidden = false;
    $("dismiss").hidden = true;
    unread();
    arm();
    read();
    return natural();
  };
  window.rearmAsk = () => {
    if (document.body.dataset.state === "asking") arm();
  };
  window.focusAsk = () => $("card").focus();
  window.withdrawAsk = (id, why) => {
    if (id !== current) return;
    disarm();
    document.body.dataset.state = "withdrawn";
    $("more").hidden = true;
    $("status").textContent = why;
    $("allow").hidden = true;
    $("choices").hidden = true;
    $("refuse").hidden = true;
    $("dismiss").hidden = false;
  };
  const changed = () => {
    unread();
    window.rearmAsk();
    read();
    if (current === "") return;
    count += 1;
    document.title = "${ASK_SIZE_PREFIX}" + current + ":" + natural() + ":" + count;
  };
  $("details").addEventListener("toggle", changed);
  $("target").addEventListener("scroll", read);
  $("content").addEventListener("scroll", read);
  document.addEventListener("visibilitychange", window.rearmAsk);
  window.addEventListener("resize", changed);
  window.addEventListener("blur", window.rearmAsk);
  document.addEventListener("pointermove", (event) => {
    if (event.isTrusted && ready()) moved = true;
  });
  const guard = (button, kind) => {
    button.addEventListener("pointerdown", (event) => {
      // A finger or a pen can't hover: their press after the second is their move.
      if (event.isTrusted && ready() && event.pointerType !== "mouse") moved = true;
      pressed = event.isTrusted && ready() && moved ? button : null;
    });
    button.addEventListener("click", (event) => {
      // A pointer click only: a key pressed on a focused button clicks with no detail.
      if (!event.isTrusted || event.detail < 1 || !ready() || !moved || pressed !== button) return;
      if (performance.now() - shownAt < ${ASK_ARM_MS}) return;
      disarm();
      answer(kind);
    });
    button.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      if (!event.isTrusted || event.repeat || !ready()) return;
      if (performance.now() - shownAt < ${ASK_ARM_MS}) return;
      disarm();
      answer(kind);
    });
  };
  const choice = (label, at) => {
    const button = text("button", "", label);
    button.type = "button";
    guard(button, "choice-" + at);
    return button;
  };
  guard($("allow"), "allow");
  $("refuse").addEventListener("click", () => {
    disarm();
    answer("refuse");
  });
  $("dismiss").addEventListener("click", () => answer("dismiss"));
})();
`;

/**
 * The page, whole, as a `data:` address loads it: its own opaque origin, nothing fetched. As a card
 * it draws its own edge; in a window of its own the window is that.
 */
export const askPage = (
  colors: AskColors,
  as: "card" | "window" = "card",
): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Gram is asking</title>
<style>
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  html, body { height: 100%; }
  body { margin: 0; background: ${colors.background}; overflow: hidden; }
  #card {
    height: 100%; font: 14px/20px "Inter Variable", Inter, system-ui, -apple-system, "Segoe UI", sans-serif;
    color: ${colors.foreground}; user-select: none;
    display: flex; flex-direction: column; ${as === "card" ? `border: 1px solid ${colors.edge}; border-radius: 16px;` : ""}
    overflow: hidden; scrollbar-color: ${colors.muted} transparent; scrollbar-width: thin;
  }
  #content { flex: 0 1 auto; min-height: 0; overflow: auto; padding: 14px 16px 0; }
  h1 { font-size: 14px; line-height: 20px; font-weight: 600; margin: 0 0 8px; }
  #body { margin: 0; }
  ul { margin: 8px 0 0; padding-left: 18px; }
  .row { display: flex; gap: 12px; }
  .label { color: ${colors.muted}; min-width: 108px; flex: none; }
  .value { overflow-wrap: anywhere; min-width: 0; }
  .title { color: ${colors.muted}; font-size: 13px; }
  .command {
    font: 13px/20px ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace;
    white-space: pre-wrap; overflow-wrap: anywhere; user-select: text;
    background: ${colors.fill}; border: 1px solid ${colors.border}; border-radius: 12px;
    padding: 8px 12px; max-height: 182px; overflow: auto;
  }
  #more { color: ${colors.warning}; font-size: 13px; }
  #where { font: 13px/20px ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace; }
  .in { margin-top: 8px; }
  #warnings { color: ${colors.warning}; margin: 0 0 8px; }
  #notable { font-size: 13px; }
  .server { border-left: 2px solid ${colors.border}; padding-left: 12px; margin-top: 10px; }
  details { margin-top: 10px; font-size: 13px; }
  summary { color: ${colors.muted}; cursor: pointer; width: max-content; }
  summary:hover { color: ${colors.foreground}; }
  details[open] summary { margin-bottom: 6px; }
  #facts { margin-top: 4px; }
  .esc { border: 1px solid ${colors.warning}; color: ${colors.warning}; border-radius: 4px; padding: 0 2px; }
  .nl { color: ${colors.muted}; }
  #actions {
    flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px 16px 14px;
  }
  button {
    font: inherit; font-weight: 500; height: 28px; padding: 0 12px; border-radius: 12px;
    border: 1px solid ${colors.border}; background: transparent; color: inherit; cursor: pointer;
  }
  #allow { background: ${colors.accent}; color: ${colors.onAccent}; border-color: ${colors.accent}; }
  #choices { display: flex; flex-wrap: wrap; gap: 8px; margin-left: auto; }
  #choices button { color: ${colors.muted}; }
  @media (max-width: 660px) {
    #choices { flex-basis: 100%; margin-left: 0; }
    #more { order: 1; }
  }
  #choices button[aria-disabled="false"]:hover { color: ${colors.foreground}; }
  #allow[aria-disabled="true"], #choices button[aria-disabled="true"] { opacity: 0.5; cursor: default; }
  button:focus-visible, summary:focus-visible { outline: 2px solid ${colors.accent}; outline-offset: 2px; }
  #status { color: ${colors.warning}; font-weight: 600; }
  body[data-state="withdrawn"] #content { opacity: 0.5; }
</style>
</head>
<body data-state="idle">
<div id="card" role="group" aria-labelledby="heading" tabindex="-1">
<div id="content">
  <h1 id="heading"></h1>
  <div data-section><ul id="warnings"></ul></div>
  <div data-section><p id="body"></p></div>
  <div data-section>
    <div class="command" id="target" role="group" tabindex="0"></div>
  </div>
  <div class="row in" data-section><span class="label">In folder</span><span class="value" id="where"></span></div>
  <div class="row in" data-section><span class="label">Size</span><span class="value" id="size"></span></div>
  <div class="row" data-section><span class="label">Touches</span><span class="value" id="touches"></span></div>
  <div class="row" data-section><span class="label">The agent says</span><span class="value" id="agent"></span></div>
  <div data-section><ul id="notable"></ul></div>
  <div class="server" data-section><div class="title">The server says</div><div id="says"></div></div>
  <details id="details">
    <summary>Details</summary>
    <div data-section><div class="title">What it runs</div><ul id="facts"></ul></div>
    <div class="row in" data-section><span class="label">Lent folder</span><span class="value" id="folder"></span></div>
    <div class="row" data-section><span class="label">Server</span><span class="value" id="server"></span></div>
    <div data-section><span id="grant"></span></div>
    <div class="server" data-section><div class="title">The server says</div><div id="says-more"></div></div>
  </details>
</div>
<div id="actions">
  <button id="allow" type="button" aria-disabled="true"></button>
  <button id="refuse" type="button">Don't run</button>
  <button id="dismiss" type="button" hidden>Dismiss</button>
  <span id="more" role="status" hidden>Scroll to read all of it first.</span>
  <span id="status" role="status"></span>
  <div id="choices" hidden></div>
</div>
</div>
<script>${script}</script>
</body>
</html>`;

/** `choice-<n>`: the nth of the view's `choices`. */
export type AskPageAnswer = "allow" | "refuse" | "dismiss" | `choice-${number}`;
const isAskPageAnswer = (answer: string | undefined): answer is AskPageAnswer =>
  answer !== undefined && /^(?:allow|refuse|dismiss|choice-[0-9])$/.test(answer);

/** Which of the view's `choices` an answer takes, if it takes one. */
export const askChoiceOf = (answer: AskPageAnswer): number | undefined =>
  answer.startsWith("choice-") ? Number(answer.slice("choice-".length)) : undefined;

/** Whether an answer says yes, and so counts only once the ask kept still for its second. */
export const saysYes = (answer: AskPageAnswer): boolean =>
  answer !== "refuse" && answer !== "dismiss";

/** Reads an answer from the page's title: which show it answers, and what. */
export const askAnswerOf = (
  title: string,
): { readonly show: string; readonly answer: AskPageAnswer } | undefined => {
  const match = /^gram-ask:([A-Za-z0-9_-]{8,64}):(allow|refuse|dismiss|choice-[0-9]):[0-9]+$/.exec(
    title,
  );
  if (match === null) return undefined;
  const answer = match[2];
  return isAskPageAnswer(answer) ? { show: match[1] ?? "", answer } : undefined;
};

/** Reads from the page's title how tall the content of `show` wants to be. */
export const askSizeOf = (
  title: string,
): { readonly show: string; readonly height: number } | undefined => {
  const match = /^gram-ask-size:([A-Za-z0-9_-]{8,64}):([0-9]{1,5}):[0-9]+$/.exec(title);
  return match === null ? undefined : { show: match[1] ?? "", height: Number(match[2]) };
};
