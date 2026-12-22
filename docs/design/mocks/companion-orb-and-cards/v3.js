// The strip belongs to Preview. Switching surfaces only changes paint on the
// existing specimen. The v2 conversation and orb stay mounted.
{
  const names = [
    "Mist",
    "Clear",
    "Satin",
    "Glacier",
    "Sea glass",
    "Lilac",
    "Parchment",
    "Rose clay",
    "Smoke",
    "Graphite",
  ];
  const stage = document.querySelector(".stage");
  const picker = document.querySelector(".picker");
  const group = picker.querySelector(".swatches");
  const label = picker.querySelector("output");
  picker.addEventListener("pointerdown", (event) => event.stopPropagation());
  const swatches = names.map((name, index) => {
    const number = String(index + 1);
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.surface = number;
    button.setAttribute("role", "radio");
    button.setAttribute("aria-label", number + " " + name);
    button.textContent = number;
    button.addEventListener("click", () => choose(index));
    group.append(button);
    return button;
  });
  function choose(index) {
    const selected = swatches[index];
    for (const button of swatches) {
      button.tabIndex = button === selected ? 0 : -1;
      button.setAttribute("aria-checked", String(button === selected));
    }
    label.textContent = selected.getAttribute("aria-label");
    stage.dataset.surface = selected.dataset.surface;
    const url = new URL(location.href);
    url.searchParams.set("card", stage.dataset.surface);
    if (url.href !== location.href) history.replaceState(null, "", url);
  }
  group.addEventListener("keydown", (event) => {
    const length = names.length;
    const index = swatches.indexOf(event.target);
    const next = (index + 1) % length;
    const previous = (index + length - 1) % length;
    const target = {
      ArrowRight: next,
      ArrowDown: next,
      ArrowLeft: previous,
      ArrowUp: previous,
      Home: 0,
      End: length - 1,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    choose(target);
    swatches[target].focus({ preventScroll: true });
  });
  const initial = Number(new URL(location.href).searchParams.get("card")) - 1;
  choose(swatches[initial] ? initial : 0);
}
