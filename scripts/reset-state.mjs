import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const KEEP_TABS = process.argv.includes("--keep-tabs");
const KEEP_CLI = process.argv.includes("--keep-cli");
const FORCE = process.argv.includes("--force");

const LINK_PATH = "/usr/local/bin/rvw";

function userDataDir() {
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "Reviewer");
  }
  if (process.platform === "win32") {
    return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Reviewer");
  }
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "Reviewer");
}

function appIsRunning() {
  if (process.platform === "win32") {
    return false;
  }
  for (const pattern of [
    "Reviewer.app/Contents/MacOS/Reviewer",
    "node_modules/electron/dist/Electron.app",
    "node_modules/electron/dist/electron",
  ]) {
    try {
      execFileSync("pgrep", ["-f", pattern], { stdio: "ignore" });
      return true;
    } catch {}
  }
  return false;
}

const done = [];
const skipped = [];

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function resetFirstRunFlag(dir) {
  const path = join(dir, "settings.json");
  const settings = readJson(path);
  if (settings === null) {
    skipped.push("guide — no settings file yet, so it already opens on launch");
    return;
  }
  if (settings.onboarded === undefined) {
    skipped.push("guide — already unseen");
    return;
  }
  delete settings.onboarded;
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
  done.push("guide — will open again on the next launch");
}

function resetSessions(dir) {
  const path = join(dir, "sessions.json");
  const sessions = readJson(path);
  if (sessions === null) {
    skipped.push("tabs — none stored");
    return;
  }
  const count = Array.isArray(sessions.sessions) ? sessions.sessions.length : 0;
  if (count === 0 && sessions.activeSessionId === null) {
    skipped.push("tabs — already empty");
    return;
  }
  copyFileSync(path, `${path}.bak`);
  writeFileSync(
    path,
    `${JSON.stringify({ ...sessions, sessions: [], activeSessionId: null }, null, 2)}\n`,
  );
  done.push(`tabs — cleared ${count} (kept a copy at sessions.json.bak)`);
}

function removeCli() {
  if (!existsSync(LINK_PATH)) {
    skipped.push("rvw — not installed");
    return;
  }
  try {
    rmSync(LINK_PATH);
  } catch {
    console.log(`Removing ${LINK_PATH} needs an admin password.`);
    try {
      execFileSync("sudo", ["rm", "-f", LINK_PATH], { stdio: "inherit" });
    } catch {}
  }
  if (existsSync(LINK_PATH)) {
    skipped.push(`rvw — still at ${LINK_PATH}; remove it with: sudo rm ${LINK_PATH}`);
  } else {
    done.push(`rvw — removed ${LINK_PATH}`);
  }
}

if (appIsRunning() && !FORCE) {
  console.error(
    [
      "Reviewer looks like it is still running.",
      "",
      "Quit it first — a live app holds this state in memory and writes it back on quit, so",
      "the reset would be undone by the very window you were about to test in.",
      "",
      "Run with --force to reset anyway.",
    ].join("\n"),
  );
  process.exit(1);
}

const dir = userDataDir();
resetFirstRunFlag(dir);
if (KEEP_TABS) {
  skipped.push("tabs — kept (--keep-tabs)");
} else {
  resetSessions(dir);
}
if (KEEP_CLI) {
  skipped.push("rvw — kept (--keep-cli)");
} else {
  removeCli();
}

console.log(`\nReset for a first launch — ${dir}`);
for (const line of done) {
  console.log(`  ✓ ${line}`);
}
for (const line of skipped) {
  console.log(`  · ${line}`);
}
console.log("\nNext: bun run dev\n");
