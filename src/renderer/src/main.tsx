import "./index.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initInputModality } from "./lib/input-modality";
import { useGitHubStore } from "./stores/github";
import { useReviewStore } from "./stores/review";
import { useSettingsStore } from "./stores/settings";

void useSettingsStore.getState().init();

void useGitHubStore.getState().load();

initInputModality();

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
