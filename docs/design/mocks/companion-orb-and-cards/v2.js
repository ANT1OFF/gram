// Local simulation. The input, approvals and picture consent never leave the page.
const examples = {
  Reply: {
    status: "1 new reply",
    summary: "Back to the results. Your search stays open, with the same match selected.",
    detail: "Replied · Keep the selected result",
  },
  Working: {
    status: "Checking shortcuts",
    summary: "I’m checking where focus lands when you close a result.",
    detail: "Working · Check the Escape key in search",
  },
  Approval: {
    status: "Needs you",
    summary: "Run the search tests?",
    detail: "Waiting for approval · Run the search tests",
  },
  Failed: {
    status: "Test failed",
    summary: "Focus went back to the first match. I’ll check why the selection was lost.",
    detail: "Failed · Restore the selected result",
  },
  Quiet: {
    status: "Do not disturb",
    summary: "Back to the results. Your search stays open, with the same match selected.",
    detail: "Do not disturb · 1 waiting",
  },
  Rest: {
    status: "Nothing running",
    summary: "Back to the results. Your search stays open, with the same match selected.",
    detail: "Done · Restore the selected result",
  },
};

function dots(size, lit) {
  const mote = size === 9;
  const box = mote ? 40 : 16;
  const pitch = mote ? 40 / 9.6 : 3;
  const center = (n) => box / 2 + (n - (size - 1) / 2) * pitch;
  const circles = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (mote && (x === 0 || x === 8) && (y === 0 || y === 8)) continue;
      const litUp = lit.includes(10 * y + x);
      const cheek = mote && y === 6 && (x === 1 || x === 7);
      const opacity = cheek ? 0.5 : litUp ? 1 : 0.22;
      const radius = ((litUp || cheek ? 1.6 : 0.72) * pitch) / 4.3;
      circles.push(
        `<circle cx="${center(x)}" cy="${center(y)}" r="${radius}" opacity="${opacity}"/>`,
      );
    }
  }
  const body = mote ? '<rect width="40" height="40" rx="13" fill="var(--fg)"/>' : "";
  return `<svg aria-hidden="true" viewBox="0 0 ${box} ${box}" fill="${mote ? "var(--surface-1)" : "currentColor"}">${body}${circles.join("")}</svg>`;
}

const mote = dots(9, [32, 42, 36, 46, 63, 74, 65]);
const activityGlyph = dots(5, [3, 11, 13, 21, 22, 23, 30, 31, 32, 33, 34, 40, 41, 42, 43, 44]);

function mount(board) {
  const find = (s) => board.querySelector(s);
  const frame = find(".board-frame");
  const face = find(".face");
  const chat = find(".chat");
  const top = find(".status");
  const peek = find(".peek");
  const side = find(".side");
  const activity = find(".activity");
  const draft = find("textarea");
  const dock = find(".approval");
  const hint = find(".hint");
  const drop = find(".drop");
  const custom = find(".custom");
  const menu = find(".menu");
  const more = find(".more");
  const send = find(".send");
  const size = find("#size");
  const mine = find(".mine");
  const original = mine.textContent;
  const receipt = find(".receipt");
  let state;
  let skin = "orb";
  let folded = false;
  let pinned = false;
  let timer;
  let guard;
  let previous;
  let originalDraft;
  function setMaterial(mode) {
    frame.dataset.material = mode;
    frame.classList.toggle("solid", mode === "solid");
    find('[name="solid"]').checked = mode === "solid";
    board
      .querySelectorAll("[data-glass]")
      .forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.glass === mode)));
    find(".explanation").textContent = {
      native:
        "Native uses translucent edges and a denser centre. Other windows stay sharp behind it.",
      app: "Inside Gram the card can blur its backdrop. Reduced transparency or higher contrast keeps it solid.",
      solid: "Solid keeps desktop details out of the card.",
    }[mode];
  }
  board
    .querySelectorAll("[data-glass]")
    .forEach((b) => b.addEventListener("click", () => setMaterial(b.dataset.glass)));
  setMaterial("native");
  find("#landscape").addEventListener(
    "change",
    (event) => (frame.dataset.backdrop = event.target.value),
  );
  activity.innerHTML = activityGlyph + "<span>Activity</span>";

  function paintFace() {
    const art = find(".art");
    art.className = "art " + skin;
    art.innerHTML = art.classList.contains("mote") ? mote : "";
    face.setAttribute("aria-expanded", String(!chat.hidden));
    face.setAttribute(
      "aria-label",
      (chat.hidden ? "Open" : "Close") + " chat · " + hint.textContent,
    );
    find(".dnd").hidden = state !== "Quiet";
    find(".count").hidden =
      !["Quiet", "Approval", "Failed"].includes(state) && !(chat.hidden && state === "Reply");
  }

  function tools(open) {
    menu.hidden = !open;
    more.setAttribute("aria-expanded", String(open));
    more.setAttribute("aria-label", open ? "Hide more" : "More");
  }

  function placeActivity() {
    const fallback = !activity.hasAttribute("data-fresh") && !folded;
    activity.hidden = !side.hidden;
    activity.classList.toggle("icon", !fallback);
    activity.setAttribute(
      "aria-label",
      activity.hasAttribute("data-fresh") ? "Show activity · New activity" : "Show activity",
    );
    if (fallback) menu.prepend(activity);
    else more.after(activity);
  }

  function showPeek(show) {
    clearTimeout(timer);
    if (show && (!menu.hidden || !custom.hidden || !side.hidden || chat.hidden)) return;
    peek.hidden = !show;
    top.setAttribute("aria-expanded", String(show));
    if (!show) pinned = false;
  }

  function closeExtras() {
    showPeek(false);
    hint.hidden = drop.hidden = side.hidden = custom.hidden = true;
    tools(false);
    placeActivity();
  }

  function armDock() {
    clearTimeout(guard);
    if (dock.hidden || chat.hidden) return;
    const buttons = dock.querySelectorAll("button");
    buttons.forEach((b) => (b.disabled = true));
    guard = setTimeout(() => buttons.forEach((b) => (b.disabled = false)), 500);
  }

  function showLatest() {
    const log = find(".exchange");
    log.scrollTop = log.scrollHeight;
  }

  function showChat(open) {
    closeExtras();
    chat.hidden = !open;
    paintFace();
    armDock();
    if (open) {
      draft.focus({ preventScroll: true });
      showLatest();
    }
  }

  function showState(next) {
    const incoming = chat.hidden && custom.hidden && ["Reply", "Approval", "Failed"].includes(next);
    state = next;
    const example = examples[state];
    const quiet = state === "Quiet";
    const rest = state === "Rest";
    const approval = state === "Approval";
    const failed = state === "Failed";
    closeExtras();
    dock.hidden = !approval;
    if (chat.style.height) applyDensity(parseFloat(chat.style.height));
    chat.hidden = quiet || rest || incoming;
    drop.hidden = !incoming;
    receipt.hidden = true;
    mine.textContent = original;
    find(".topic").textContent = quiet ? "Gram" : "Search";
    find(".line").textContent = example.status;
    find(".detail").textContent = example.detail;
    find(".answer").textContent = approval
      ? "I’ve added a check for keyboard focus."
      : example.summary;
    find(".last").textContent = example.detail;
    drop.querySelector(".meta").textContent = quiet ? "" : "Search · " + example.status;
    drop.querySelector(".summary").textContent = quiet ? "" : example.summary;
    hint.textContent = quiet
      ? example.detail
      : rest
        ? "Gram · nothing running"
        : state === "Reply"
          ? "Replied · Search: " + example.summary
          : "Search · " + example.status;
    activity.toggleAttribute("data-fresh", state === "Reply" || failed);
    placeActivity();
    paintFace();
    armDock();
    showLatest();
  }

  function selectState(next) {
    mockKit.setState(board, next);
    showState(next);
  }
  find(".board-states").addEventListener("click", (event) => {
    if (event.target.matches("button")) {
      folded = false;
      showState(board.dataset.state);
    }
  });

  function resize() {
    chat.removeAttribute("style");
    const compact = size.selectedIndex === 1;
    frame.classList.toggle("mini", compact);
    if (compact && originalDraft === undefined && draft.defaultValue === draft.value) {
      originalDraft = draft.value;
      draft.value = "Keep the scroll position too.\nCheck the keyboard shortcut again.";
    } else if (!compact && originalDraft !== undefined) {
      if (draft.value === "Keep the scroll position too.\nCheck the keyboard shortcut again.")
        draft.value = originalDraft;
      originalDraft = undefined;
    }
    armDock();
    showLatest();
  }
  size.addEventListener("change", resize);
  function applyDensity(height) {
    frame.classList.toggle("mini", height < (dock.hidden ? 260 : 420));
  }
  // The preview gives the free corner room to travel between the two sample widths.
  const grip = find(".grip");
  grip.addEventListener("dblclick", () => {
    size.selectedIndex = 0;
    resize();
  });
  let drag;
  grip.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    grip.setPointerCapture(event.pointerId);
    const start = chat.getBoundingClientRect();
    const direction = grip.getBoundingClientRect().left < start.left + 20 ? -1 : 1;
    drag?.abort();
    drag = new AbortController();
    grip.addEventListener(
      "pointermove",
      (move) => {
        if (!grip.hasPointerCapture(move.pointerId)) return;
        const width = Math.max(
          280,
          Math.min(340, start.width + direction * (move.clientX - event.clientX)),
        );
        const height = Math.max(200, Math.min(480, start.height + move.clientY - event.clientY));
        chat.style.width = width + "px";
        chat.style.height = height + "px";
        applyDensity(height);
        size.selectedIndex = 2;
      },
      { signal: drag.signal },
    );
  });
  grip.addEventListener("lostpointercapture", () => {
    drag?.abort();
    armDock();
    showLatest();
  });
  find(".scale").addEventListener("click", (event) => {
    event.currentTarget.setAttribute("aria-pressed", String(frame.classList.toggle("large")));
    armDock();
    showLatest();
  });
  function hover() {
    if (!chat.hidden || !custom.hidden || !drop.hidden) return;
    hint.hidden = false;
    drop.hidden = true;
  }
  face.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "mouse") hover();
  });
  const hideHint = () => (hint.hidden = true);
  face.addEventListener("pointerleave", hideHint);
  face.addEventListener("pointercancel", hideHint);
  face.addEventListener("focus", () => {
    if (face.matches(":focus-visible")) hover();
  });
  face.addEventListener("blur", () => (hint.hidden = true));
  face.addEventListener("click", () => showChat(chat.hidden));
  face.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    showChat(false);
    custom.hidden = false;
  });
  drop.addEventListener("click", () => showChat(true));

  function enterStatus(event) {
    if (event.pointerType !== "mouse" || pinned) return;
    clearTimeout(timer);
    timer = setTimeout(() => showPeek(true), 220);
  }
  function leaveStatus() {
    if (pinned) return;
    clearTimeout(timer);
    timer = setTimeout(() => showPeek(false), 160);
  }
  for (const region of [top, peek]) {
    region.addEventListener("pointerenter", enterStatus);
    region.addEventListener("pointerleave", leaveStatus);
  }
  top.addEventListener("click", () => {
    pinned = !pinned;
    showPeek(pinned);
  });
  more.addEventListener("click", () => {
    showPeek(false);
    tools(menu.hidden);
    if (!menu.hidden && more.matches(":focus-visible")) menu.querySelector("button").focus();
  });
  frame.addEventListener("pointerdown", (event) => {
    if (!event.target.closest(".tools")) tools(false);
    if (!event.target.closest(".peek, .status")) showPeek(false);
  });
  activity.addEventListener("click", () => {
    previous = [draft.selectionStart, draft.selectionEnd];
    closeExtras();
    side.hidden = false;
    folded = true;
    activity.removeAttribute("data-fresh");
    placeActivity();
    find('[data-action="fold"]').focus({ preventScroll: true });
  });
  function returnToChat() {
    showChat(true);
    if (previous) draft.setSelectionRange(...previous);
    previous = undefined;
  }

  function decide(allowed) {
    if (dock.hidden || chat.hidden) return;
    selectState(allowed ? "Working" : "Rest");
    showChat(true);
    receipt.textContent = (allowed ? "Allowed once" : "Denied") + " · bun run test search";
    receipt.hidden = false;
    find(".answer").textContent = allowed
      ? "I’ll run the search tests."
      : "I’ll leave the tests for later.";
    showLatest();
  }
  const actions = {
    fold: returnToChat,
    back: () => {
      showPeek(false);
      top.focus();
    },
    custom: () => {
      showChat(false);
      custom.hidden = false;
    },
    reset: () => {
      size.selectedIndex = 0;
      resize();
    },
    look: () => {
      tools(false);
      find(".consent").hidden = false;
    },
    omit: () => {
      find(".consent").hidden = true;
      draft.focus();
    },
    allow: () => decide(true),
    deny: () => decide(false),
  };
  frame.querySelectorAll("[data-action]").forEach((button) => {
    button.addEventListener("click", actions[button.dataset.action]);
  });
  for (const button of frame.querySelectorAll("[data-skin]")) {
    button.addEventListener("click", () => {
      skin = button.dataset.skin;
      frame
        .querySelectorAll("[data-skin]")
        .forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
      paintFace();
    });
  }
  custom.addEventListener("change", (event) => {
    if (event.target.name === "solid") setMaterial(event.target.checked ? "solid" : "native");
    else frame.classList.toggle("still", event.target.checked);
  });
  draft.addEventListener("input", () => {
    send.disabled = !draft.value.trim();
    previous = undefined;
  });
  draft.addEventListener("focus", () => {
    tools(false);
    showPeek(false);
  });
  draft.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat && !send.disabled) {
      send.classList.add("pressed");
      draft.form.requestSubmit();
      if (event.ctrlKey || event.metaKey) showChat(false);
    }
  });
  const releaseSend = () => send.classList.remove("pressed");
  draft.addEventListener("keyup", releaseSend);
  draft.addEventListener("blur", releaseSend);
  draft.form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!draft.value.trim()) return;
    const text = draft.value;
    if (dock.hidden) selectState("Working");
    else showPeek(false);
    mine.textContent = text;
    draft.value = "";
    send.disabled = true;
    find(".consent").hidden = true;
    draft.focus();
    showLatest();
  });
  frame.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.repeat && event.target.closest("button"))
      event.preventDefault();
    if (event.key !== "Escape") return;
    event.stopPropagation();
    if (!side.hidden) returnToChat();
    else if (!menu.hidden) {
      tools(false);
      more.focus();
    } else if (!peek.hidden) actions.back();
    else {
      showChat(false);
      face.focus();
    }
  });

  showState(board.dataset.state);
}

document.querySelectorAll(".board").forEach(mount);

// A still wallpaper, drawn once. No sampled pixels or desktop access.
const layer = (id, markup) => (document.getElementById(id).innerHTML = markup);
const repeat = (n, draw) => Array.from({ length: n }, (_, i) => draw(i)).join("");
const coord = (n) => n.toFixed(1);

function drawLandscape() {
  let seed = 254;
  function random() {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  }
  layer(
    "stars",
    repeat(
      62,
      () =>
        `<circle cx="${coord(random() * 656)}" cy="${coord(random() * 125)}" r="${coord(0.2 + random() * 0.75)}"/>`,
    ),
  );

  // Fracture each ridgeline into a different silhouette, including its reflection.
  function ridge(points, tone, roughness, trees = false) {
    let d = "M0 282";
    let forest = "";
    for (let i = 0; i < points.length - 1; i++) {
      const [x, y] = points[i],
        [u, v] = points[i + 1];
      for (let j = x; j < u; j += 2) {
        const h = y + ((v - y) * (j - x)) / (u - x) + (random() - 0.5) * roughness;
        d += "L" + j + " " + coord(h);
        if (trees && h < 279)
          forest += `<use href="#tree" transform="translate(${j} ${coord(h + 1)}) scale(${coord(0.12 + random() * 0.24)})"/>`;
      }
    }
    return `<g fill="var(--${tone})"><path d="${d}L656 ${points.at(-1)[1]}V282Z"/>${forest}</g>`;
  }
  layer(
    "ridges",
    [
      ridge(
        [
          [0, 144],
          [44, 173],
          [91, 124],
          [108, 132],
          [140, 98],
          [191, 166],
          [304, 201],
          [430, 173],
          [515, 220],
          [588, 190],
          [604, 193],
          [649, 152],
          [656, 155],
        ],
        "far",
        5,
      ),
      ridge(
        [
          [0, 193],
          [88, 160],
          [154, 207],
          [172, 194],
          [251, 227],
          [413, 197],
          [528, 245],
          [583, 223],
          [618, 205],
          [656, 199],
        ],
        "mid",
        4,
      ),
      ridge(
        [
          [0, 184],
          [31, 191],
          [70, 214],
          [161, 235],
          [311, 259],
          [504, 262],
          [569, 246],
          [603, 242],
          [640, 220],
          [656, 209],
        ],
        "near",
        2,
        true,
      ),
      ridge(
        [
          [0, 228],
          [33, 249],
          [74, 256],
          [144, 276],
          [204, 282],
          [491, 282],
          [587, 267],
          [636, 250],
          [656, 247],
        ],
        "deep",
        1,
        true,
      ),
    ].join(""),
  );
  layer(
    "ripples",
    repeat(230, () => {
      const shimmer = random() < 0.33;
      const y = random() * 134;
      const x = shimmer ? 550 + (random() - 0.5) * (y + 16) : random() * 656;
      return `<path d="M${coord(x)} ${coord(282 + y)}h${coord(2 + random() * (8 + y * 0.23))}" stroke="var(--${shimmer ? "snow" : "mist"})" opacity="${coord(0.12 + random() * 0.48)}" stroke-width="${coord(0.3 + random() * 0.8)}"/>`;
    }),
  );
  layer(
    "pines",
    repeat(120, (i) => {
      const left = i < 80;
      const t = random();
      const x = left ? t * 202 : 656 - t * 128;
      const y = left ? 370 + t * 48 : 397 + t * 22;
      const scale = 0.25 + random() * (1 - t) * (left ? 5.4 : 3);
      return `<use href="#tree" transform="translate(${coord(x)} ${coord(y)}) scale(${coord(scale * 0.66)} ${coord(scale)})"/>`;
    }),
  );
}
drawLandscape();
