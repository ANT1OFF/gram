import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "../src/styles/globals.css";
import { StudioApp } from "./studio-app";
import { DRAFT_KEY, presetsText, skinsOfText, startingSet } from "./studio-model";

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("#root element missing");

async function start(root: HTMLElement) {
  const response = await fetch("/__studio/presets", { cache: "no-store" });
  const saved = skinsOfText(response.ok ? await response.text() : "");
  createRoot(root).render(
    <StrictMode>
      <StudioApp
        saved={saved}
        savedText={saved.length > 0 ? presetsText(saved) : ""}
        initial={startingSet(saved, localStorage.getItem(DRAFT_KEY))}
      />
    </StrictMode>,
  );
}

void start(rootElement);
