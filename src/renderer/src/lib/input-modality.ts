export function initInputModality(): void {
  const set = (modality: "pointer" | "keyboard"): void => {
    document.documentElement.dataset["inputModality"] = modality;
  };
  set("keyboard");
  window.addEventListener("pointerdown", () => set("pointer"), { capture: true });
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      set("keyboard");
    },
    { capture: true },
  );
}
