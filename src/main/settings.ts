import * as z from "zod";
import { AGENT_COMMAND_MAX } from "../shared/agent-command";
import { ChosenGhPath } from "../shared/github-posting";
import { SETTING_KEYS, Settings } from "../shared/settings";
import { appStore, type AppStore } from "./store";

// What main keeps in `settings.json`: the reader's settings — the contract in
// `shared/settings.ts`, which the renderer and the IPC rows share — plus what only main may
// write. Every value here is absent until set; the unset state is modelled rather than papered
// over with a placeholder, and every key salvages on its own, so one hand-edited value cannot
// cost the file.
export const SettingsFile = Settings.extend({
  // Whether the first-run guide has been through once. Absent means "never launched this app
  // before", which is exactly the condition the guide opens on — so the unset state carries the
  // meaning and there is no separate "first launch" record to keep in sync with it.
  onboarded: z.boolean().optional().catch(undefined),
  // The gh the reader picked in main's open dialog (`github/gh/chosen-gh.ts`), absent for "find
  // it". The reader's choice, but not a `Settings` key: those are the window's to write, and main
  // runs this file. Checked again before every use, and dropped when it no longer passes.
  ghPath: ChosenGhPath.optional().catch(undefined),
  // The command Review runs (`agent-command/`), absent for none: the reader's line, kept only
  // after they confirmed the exact text in main's own dialog. Not a `Settings` key for `ghPath`'s
  // reason: those are the window's to write, and main runs this. One line with no NUL here; the
  // rest of what a saved line must be is `agent-command/handlers.ts`'s, which keeps one that fails
  // and never runs it.
  agentCommand: z
    .string()
    .min(1)
    .max(AGENT_COMMAND_MAX)
    .refine((text) => !text.includes("\n") && !text.includes("\r") && !text.includes("\0"))
    .optional()
    .catch(undefined),
});
export type SettingsFile = z.infer<typeof SettingsFile>;

const DEFAULT_SETTINGS: SettingsFile = {};

/** The keys this module owns in the shared app store. Anything else on disk belongs to another
 * owner and rides through a write untouched. */
const OWNED_KEYS: ReadonlySet<string> = new Set(Object.keys(SettingsFile.shape));

/** Tolerant by design: a corrupt or stale settings file must never block startup. */
export function parseSettings(raw: unknown): SettingsFile {
  const result = SettingsFile.safeParse(raw);
  return result.success ? result.data : DEFAULT_SETTINGS;
}

// Memory is authoritative once read, disk is a write-through copy — the same shape `sessions.ts`
// uses. electron-store re-reads the file on every `get` (conf keeps no cache of its own), and
// `theme.ts` asks for the selection from `getWindowBackground()`, `applyPersistedTheme()`, and
// every `settings:get` IPC, so without this the file would be read several times before the first
// frame. The cache is keyed on the store instance rather than a flag, so re-pointing the store
// drops the stale value with it.
let cache: { store: AppStore; settings: SettingsFile } | null = null;

export function readSettings(): SettingsFile {
  try {
    const store = appStore();
    if (cache?.store !== store) {
      cache = { store, settings: parseSettings(store.store) };
    }
    return cache.settings;
  } catch (error) {
    // Corrupt JSON is already answered as {} by clearInvalidConfig; this is everything else —
    // permissions, an unreadable device — and startup continues on the defaults.
    console.error("Settings unreadable, starting from defaults:", error);
    return DEFAULT_SETTINGS;
  }
}

export function writeSettings(settings: SettingsFile): void {
  const store = appStore();
  // Memory first, and before the write that can throw: callers apply the change either way
  // (`theme.ts` flips the theme before it persists), so an unwritable disk must not leave this
  // process disagreeing with itself for the rest of the run.
  cache = { store, settings };
  // One whole-file write rather than a key at a time, so the file only ever moves between two
  // complete states: keys another owner wrote (window geometry, …) are carried across, and a
  // preference dropped from `settings` leaves disk with it.
  const carried = Object.entries(store.store).filter(([key]) => !OWNED_KEYS.has(key));
  const owned = Object.entries(settings).filter(([, value]) => value !== undefined);
  store.store = Object.fromEntries([...carried, ...owned]);
}

/** The reader's settings alone — the file with this module's own flags left out, which is
 * the shape the renderer is handed and hands back. */
export function readUserSettings(): Settings {
  const file = readSettings();
  const settings: Settings = {};
  for (const key of SETTING_KEYS) {
    const value = file[key];
    if (value !== undefined) {
      // Same key on both sides of a schema and its extension; the cast only spans the loop.
      (settings as Record<string, unknown>)[key] = value;
    }
  }
  return settings;
}

/** Replaces the reader's settings whole and keeps the file's own flags. Whole rather than
 * merged: a key absent from `next` is a setting reset to its default, and a merge would keep
 * the old choice alive on disk. Only `SETTING_KEYS` are taken from `next`, whatever else it
 * holds: the file's own keys include the gh main runs (`ghPath`) and the command it runs
 * (`agentCommand`), and `settings:set`'s parse stripping them is one guard too few for that. */
export function writeUserSettings(next: Settings): void {
  const file = readSettings();
  const written: SettingsFile = {};
  for (const [key, value] of Object.entries(file)) {
    if (!SETTING_KEYS.includes(key as keyof Settings)) {
      (written as Record<string, unknown>)[key] = value;
    }
  }
  for (const key of SETTING_KEYS) {
    if (next[key] !== undefined) {
      // Same key on both sides of a schema and its extension; the cast only spans the loop.
      (written as Record<string, unknown>)[key] = next[key];
    }
  }
  writeSettings(written);
}

/** The gh the reader picked, as stored, or null for none. */
export function readChosenGhPath(): string | null {
  return readSettings().ghPath ?? null;
}

/** Keeps (or, with null, forgets) the gh the reader picked. Main's own: no IPC row writes it. */
export function writeChosenGhPath(path: string | null): void {
  const next: SettingsFile = { ...readSettings() };
  if (path === null) {
    delete next.ghPath;
  } else {
    next.ghPath = path;
  }
  writeSettings(next);
}

/** The reader's command as stored, or null for none. */
export function readAgentCommand(): string | null {
  return readSettings().agentCommand ?? null;
}

/** Keeps (or, with null, forgets) the reader's command. Main's own: only `command:propose`, after
 * the reader's confirmation, and `command:remove` call it. */
export function writeAgentCommand(command: string | null): void {
  const next: SettingsFile = { ...readSettings() };
  if (command === null) {
    delete next.agentCommand;
  } else {
    next.agentCommand = command;
  }
  writeSettings(next);
}
