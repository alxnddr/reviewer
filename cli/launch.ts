import { spawnSync } from "node:child_process";
import { errorMessage } from "../src/shared/errors";
import { REVIEW_BEHIND_SWITCH, REVIEW_REPO_SWITCH } from "../src/shared/node/reviews-dir";

// Must match appId in electron-builder.yml.
export const APP_BUNDLE_ID = "dev.al.reviewer";
export const APP_PRODUCT_NAME = "Reviewer";

// Absolute so a PATH shim cannot intercept the launch.
const MACOS_OPEN = "/usr/bin/open";

export type LaunchResult = { readonly ok: true } | { readonly ok: false; readonly message: string };

export function openArgsFor(
  platform: NodeJS.Platform,
  absolutePath: string,
  repo: string | null = null,
  behind = false,
): readonly string[] | null {
  if (platform === "darwin") {
    const repoArgs = repo === null ? [] : [`${REVIEW_REPO_SWITCH}=${repo}`];
    // -g stops LaunchServices raising the app; the switch stops the app raising itself.
    const background = behind ? ["-g"] : [];
    const behindArgs = behind ? [REVIEW_BEHIND_SWITCH] : [];
    return [
      ...background,
      "-n",
      "-b",
      APP_BUNDLE_ID,
      "--args",
      absolutePath,
      ...repoArgs,
      ...behindArgs,
    ];
  }
  return null;
}

export function launchReviewer(
  platform: NodeJS.Platform,
  absolutePath: string,
  repo: string | null = null,
  behind = false,
): LaunchResult {
  const args = openArgsFor(platform, absolutePath, repo, behind);
  if (args === null) {
    return {
      ok: false,
      message: `rvw open launches the macOS ${APP_PRODUCT_NAME} app; on ${platform} open ${absolutePath} from ${APP_PRODUCT_NAME}'s File → Open, or drag it onto the window`,
    };
  }

  let result;
  try {
    result = spawnSync(MACOS_OPEN, [...args], { encoding: "utf8" });
  } catch (error) {
    return { ok: false, message: `could not launch ${APP_PRODUCT_NAME}: ${errorMessage(error)}` };
  }
  if (result.error !== undefined) {
    return {
      ok: false,
      message: `could not launch ${APP_PRODUCT_NAME}: ${errorMessage(result.error)}`,
    };
  }
  if (result.status !== 0) {
    const detail = (result.stderr ?? "").trim() || `exit ${result.status ?? "signal"}`;
    return {
      ok: false,
      message: `could not launch ${APP_PRODUCT_NAME} (is it installed?): ${detail}`,
    };
  }
  return { ok: true };
}
