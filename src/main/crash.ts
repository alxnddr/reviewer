import { app, dialog } from "electron";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { inspect } from "node:util";

const CRASH_LOG_NAME = "main-crash.log";

type CrashKind = "uncaughtException" | "unhandledRejection";

export function crashLogPath(): string {
  return join(app.getPath("logs"), CRASH_LOG_NAME);
}

function describeCrash(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? `${error.name}: ${error.message}`;
  }
  return inspect(error, { depth: 3 });
}

function recordCrash(logFile: string, kind: CrashKind, error: unknown): void {
  const detail = describeCrash(error);
  console.error(`${kind}:`, error);
  try {
    mkdirSync(dirname(logFile), { recursive: true });
    appendFileSync(logFile, `\n[${new Date().toISOString()}] ${kind}\n${detail}\n`, "utf8");
  } catch (writeError) {
    console.error("Crash record could not be written:", writeError);
  }
}

export function installCrashHandlers(logFile: string): void {
  let announced = false;

  const handle = (kind: CrashKind, error: unknown): void => {
    recordCrash(logFile, kind, error);
    if (announced) {
      return;
    }
    announced = true;
    dialog.showErrorBox(
      "Reviewer hit an unexpected error",
      `${kind}\n\n${describeCrash(error)}\n\nWritten to ${logFile}.`,
    );
  };

  process.on("uncaughtException", (error) => {
    handle("uncaughtException", error);
  });
  process.on("unhandledRejection", (reason) => {
    handle("unhandledRejection", reason);
  });
}
