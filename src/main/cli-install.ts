import { app, BrowserWindow, dialog, type MessageBoxOptions } from "electron";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { CliInstallResult, CliStatus } from "../shared/cli";

const INSTALL_DIR = "/usr/local/bin";
const LINK_PATH = `${INSTALL_DIR}/rvw`;

function bundledCliPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, "cli", "rvw.js")
    : join(app.getAppPath(), "dist", "rvw.js");
}

function quote(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

function shimMarker(cliPath: string): string {
  return `RVW=${quote(cliPath)}`;
}

function shimScript(cliPath: string): string {
  return [
    "#!/bin/sh",
    shimMarker(cliPath),
    'if [ ! -f "$RVW" ]; then',
    '  rm -f "$0" 2>/dev/null',
    '  echo "rvw: Reviewer.app is gone — removed stale launcher." >&2',
    "  exit 127",
    "fi",
    'exec node "$RVW" "$@"',
    "",
  ].join("\n");
}

const INSTALL_PROGRAMS = {
  mkdir: "/bin/mkdir",
  cp: "/bin/cp",
  chmod: "/bin/chmod",
  rm: "/bin/rm",
} as const;

const OSASCRIPT = "/usr/bin/osascript";

type Command = readonly [keyof typeof INSTALL_PROGRAMS, ...string[]];

async function runPlain(commands: readonly Command[]): Promise<boolean> {
  for (const [program, ...argv] of commands) {
    const ok = await new Promise<boolean>((resolve) => {
      execFile(INSTALL_PROGRAMS[program], argv, (error) => resolve(error === null));
    });
    if (!ok) {
      return false;
    }
  }
  return true;
}

function runElevated(commands: readonly Command[]): Promise<boolean> {
  const script = commands
    .map(([program, ...argv]) =>
      [INSTALL_PROGRAMS[program], ...argv].map((word) => quote(word)).join(" "),
    )
    .join(" && ");
  const escaped = script.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return new Promise((resolve) => {
    execFile(
      OSASCRIPT,
      ["-e", `do shell script "${escaped}" with administrator privileges`],
      (error) => resolve(error === null),
    );
  });
}

async function runPrivileged(commands: readonly Command[]): Promise<boolean> {
  return (await runPlain(commands)) || runElevated(commands);
}

function show(options: MessageBoxOptions): Promise<unknown> {
  const window = BrowserWindow.getFocusedWindow();
  return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
}

function shadowDirs(): string[] {
  return [join(homedir(), ".local", "bin"), join(homedir(), "bin"), "/opt/homebrew/bin"];
}

function shadowingPaths(): string[] {
  const ours = shimMarker(bundledCliPath());
  return shadowDirs()
    .map((dir) => join(dir, "rvw"))
    .filter((candidate) => {
      if (!existsSync(candidate)) {
        return false;
      }
      try {
        return !readFileSync(candidate, "utf8").includes(ours);
      } catch {
        return true;
      }
    });
}

export function cliStatus(): CliStatus {
  return {
    supported: process.platform === "darwin",
    installed: existsSync(LINK_PATH),
    path: LINK_PATH,
    shadowedBy: shadowingPaths()[0]?.replace(homedir(), "~") ?? null,
  };
}

export async function installCli(): Promise<CliInstallResult> {
  const cli = bundledCliPath();
  if (!existsSync(cli)) {
    return { status: cliStatus(), problem: "missingBundle" };
  }

  try {
    const staged = join(mkdtempSync(join(tmpdir(), "rvw-install-")), "rvw");
    writeFileSync(staged, shimScript(cli), { mode: 0o755 });
    await runPrivileged([
      ["mkdir", "-p", INSTALL_DIR],
      ["cp", "-f", staged, LINK_PATH],
      ["chmod", "755", LINK_PATH],
    ]);
    for (const rival of shadowingPaths()) {
      await runPrivileged([
        ["cp", "-f", staged, rival],
        ["chmod", "755", rival],
      ]);
    }
  } catch {}

  const status = cliStatus();
  return { status, problem: status.installed ? null : "writeFailed" };
}

export async function installCliCommand(): Promise<void> {
  const { status, problem } = await installCli();
  if (problem === "missingBundle") {
    await show({
      type: "error",
      message: "Command-line tool not found",
      detail: app.isPackaged
        ? "The bundled rvw CLI is missing from this build."
        : "Build it first in development: bun run build:cli.",
    });
    return;
  }

  await show(
    status.installed
      ? {
          type: "info",
          message: "rvw installed",
          detail: `Run \`rvw\` from your terminal (${LINK_PATH}). It follows app updates, and removes itself if you delete Reviewer.`,
        }
      : {
          type: "error",
          message: "Could not install rvw",
          detail: `Writing ${LINK_PATH} failed or was cancelled.`,
        },
  );
}

export async function uninstallCliCommand(): Promise<void> {
  if (!existsSync(LINK_PATH)) {
    await show({
      type: "info",
      message: "rvw is not installed",
      detail: `Nothing to remove at ${LINK_PATH}.`,
    });
    return;
  }

  const removed = await runPrivileged([["rm", "-f", LINK_PATH]]);
  await show(
    removed
      ? { type: "info", message: "rvw removed", detail: `Deleted ${LINK_PATH}.` }
      : {
          type: "error",
          message: "Could not remove rvw",
          detail: `Deleting ${LINK_PATH} failed or was cancelled.`,
        },
  );
}
