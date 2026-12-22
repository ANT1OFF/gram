// Synthetic examples only. The two boards have independent drafts.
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
const motion = matchMedia("(prefers-reduced-motion: reduce)");

function mount(board) {
  const find = (s) => board.querySelector(s);
  const frame = find(".board-frame");
  frame.classList.add(board.id === "a-edge" ? "edge" : "header");
  frame.append(document.querySelector("#example").content.cloneNode(true));
  mockKit.hydrateIcons(frame);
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
  const size = find("select");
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
  find(".mote").innerHTML = mote;
  activity.innerHTML = activityGlyph + "<span>Activity</span>";

  function paintFace() {
    const art = find(".art");
    const current = frame.classList.contains("current");
    art.className = "art " + (current ? "mote" : skin);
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
    if (dock.hidden || chat.hidden || !side.hidden) return;
    const buttons = dock.querySelectorAll("button");
    buttons.forEach((b) => (b.disabled = true));
    guard = setTimeout(() => buttons.forEach((b) => (b.disabled = false)), 500);
  }

  function showChat(open) {
    closeExtras();
    chat.hidden = !open;
    paintFace();
    armDock();
    if (open) draft.focus({ preventScroll: true });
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
  }

  function selectState(next) {
    mockKit.setState(board, next);
    showState(next);
  }
  find(".board-states").addEventListener("click", (event) => {
    if (event.target.matches("button")) showState(board.dataset.state);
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
  });
  find(".scale").addEventListener("click", (event) => {
    event.currentTarget.setAttribute("aria-pressed", String(frame.classList.toggle("large")));
    armDock();
  });
  for (const button of frame.querySelectorAll("[data-version]")) {
    button.addEventListener("click", () => {
      frame.classList.toggle("current", button.dataset.version === "current");
      frame
        .querySelectorAll("[data-version]")
        .forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
      closeExtras();
      paintFace();
      armDock();
    });
  }

  function hover() {
    if (!chat.hidden || !custom.hidden || !drop.hidden) return;
    hint.hidden = false;
    drop.hidden = true;
  }
  function resetEyes() {
    face.style.removeProperty("--look-x");
    face.style.removeProperty("--look-y");
  }
  face.addEventListener("pointermove", (event) => {
    if (event.pointerType !== "mouse") return;
    hover();
    if (motion.matches || frame.classList.contains("still")) return;
    const box = face.getBoundingClientRect();
    face.style.setProperty("--look-x", (event.clientX - box.x - 20) * 0.105 + "px");
    face.style.setProperty("--look-y", (event.clientY - box.y - 20) * 0.075 + "px");
  });
  const hideHint = () => {
    resetEyes();
    hint.hidden = true;
  };
  motion.addEventListener("change", resetEyes);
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
  }

  function decide(allowed) {
    if (dock.hidden || chat.hidden || !side.hidden) return;
    selectState(allowed ? "Working" : "Rest");
    showChat(true);
    receipt.textContent = (allowed ? "Allowed once" : "Denied") + " · bun run test search";
    receipt.hidden = false;
    find(".answer").textContent = allowed
      ? "I’ll run the search tests."
      : "I’ll leave the tests for later.";
    const log = find(".exchange");
    log.scrollTop = log.scrollHeight;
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
    frame.classList.toggle(event.target.name, event.target.checked);
    resetEyes();
  });
  draft.addEventListener("input", () => (send.disabled = !draft.value.trim()));
  draft.addEventListener("focus", () => {
    tools(false);
    showPeek(false);
  });
  draft.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat && !send.disabled) {
      draft.form.requestSubmit();
      if (event.ctrlKey || event.metaKey) showChat(false);
    }
  });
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
  });
  frame.addEventListener("keydown", (event) => {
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
