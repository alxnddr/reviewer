import "./index.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initInputModality } from "./lib/input-modality";
import { useGitHubStore } from "./stores/github";
import { useReviewStore } from "./stores/review";
import { useSettingsStore } from "./stores/settings";

// Before first render: main shows the window on ready-to-show, so the theme must already be applied.
void useSettingsStore.getState().init();

void useGitHubStore.getState().load();

initInputModality();

// Flush debounced session writes before the window goes; main flushes to disk on will-quit.
const flushWriteBacks = (): void => useReviewStore.getState().flushWriteBacks();
window.addEventListener("beforeunload", flushWriteBacks);
window.addEventListener("pagehide", flushWriteBacks);

if (import.meta.env.DEV) {
  const { applyPreviewState } = await import("./dev/preview");
  applyPreviewState();
}

const root = document.getElementById("root");
if (!root) {
  throw new Error("index.html must contain a #root element");
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
