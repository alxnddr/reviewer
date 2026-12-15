import { type PreviewScene } from "./preview-fixtures";
import { COMMAND_SCENES_BY_NAME, seedWatchScene } from "./preview-command-scenes";
import { DIFF_SCENES } from "./preview-diff-scenes";
import { PULL_REQUEST_SCENES, seedPostingScene } from "./preview-pr-scenes";
import { START_SCENES } from "./preview-start-scenes";
import { SUMMARY_SCENES } from "./preview-summary-scenes";

const SCENES: Readonly<Record<string, PreviewScene>> = {
  ...DIFF_SCENES,
  ...SUMMARY_SCENES,
  ...PULL_REQUEST_SCENES,
  ...START_SCENES,
  ...COMMAND_SCENES_BY_NAME,
};

export function applyPreviewState(): void {
  const state = new URLSearchParams(window.location.search).get("state");
  if (state === null) {
    return;
  }
  const scene = SCENES[state];
  if (scene !== undefined) {
    scene(state);
  } else if (!seedPostingScene(state) && !seedWatchScene(state)) {
    console.error(`Unknown preview state: ${state}`);
  }
}
