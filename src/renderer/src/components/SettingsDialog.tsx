import { useEffect, useMemo, useState, type ReactElement } from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { SearchIcon } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { SettingRow } from "@/components/settings/SettingRow";
import { listMonospaceFonts } from "@/lib/local-fonts";
import { rereadGitHubSignIn } from "@/stores/github-recheck";
import {
  filterSettings,
  SETTING_ENTRIES,
  SETTING_GROUPS,
  settingSections,
  type SettingEntry,
} from "@/lib/settings-catalog";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings";
import type { SettingsPatch } from "../../../shared/settings";

export function SettingsDialog(): ReactElement {
  const open = useSettingsStore((state) => state.dialogOpen);
  const closeDialog = useSettingsStore((state) => state.closeDialog);
  const openDialog = useSettingsStore((state) => state.openDialog);
  const resolved = useSettingsStore((state) => state.resolved);
  const stored = useSettingsStore((state) => state.settings);
  const update = useSettingsStore((state) => state.update);

  const active = useSettingsStore((state) => state.dialogSection);
  const setActive = useSettingsStore((state) => state.setDialogSection);
  const [query, setQuery] = useState("");
  const fonts = useMonospaceFonts(open, resolved.diffFontFamily);

  const sections = useMemo(() => settingSections(filterSettings(SETTING_ENTRIES, query)), [query]);
  const current = sections.find((section) => section.id === active) ?? sections[0] ?? null;

  const change = (patch: SettingsPatch): void => {
    void update(patch);
  };

  const row = (entry: SettingEntry): ReactElement => (
    <SettingRow
      key={entry.key}
      entry={entry}
      resolved={resolved}
      stored={stored ?? {}}
      fonts={fonts}
      onChange={change}
    />
  );

  useEffect(() => {
    if (!open) {
      setQuery("");
    }
  }, [open]);

  useEffect(() => {
    if (open) {
      void rereadGitHubSignIn(null);
    }
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? openDialog() : closeDialog())}>
      <DialogContent className="top-[10vh] flex h-[min(38rem,80vh)] w-[min(52rem,calc(100%-4rem))] max-w-none translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-none">
        <header className="flex shrink-0 items-center gap-4 border-b border-border px-5 py-3 pr-12">
          <div className="flex min-w-0 flex-col gap-0.5">
            <DialogPrimitive.Title className="text-base leading-none font-semibold text-foreground">
              Settings
            </DialogPrimitive.Title>
            <DialogPrimitive.Description className="text-sm text-text-muted">
              Yours, not a review&apos;s: these follow you across tabs and relaunches.
            </DialogPrimitive.Description>
          </div>
          <div className="flex-1" />
          <InputGroup variant="search" className="w-64">
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              placeholder="Search settings"
              aria-label="Search settings"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
            />
          </InputGroup>
        </header>

        <div className="flex min-h-0 flex-1">
          <SectionTabs
            presentIds={sections.map((section) => section.id)}
            currentId={current?.id ?? null}
            onSelect={setActive}
          />

          <div
            role="tabpanel"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-3"
          >
            {current === null ? (
              <p className="py-8 text-center text-base text-text-muted">
                No settings match <span className="text-foreground">{query.trim()}</span>.
              </p>
            ) : (
              <section key={current.id} className="pt-2 pb-2">
                <h3 className="sr-only">{current.title}</h3>
                <div className="divide-y divide-border">{current.entries.map(row)}</div>
              </section>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type SectionId = (typeof SETTING_GROUPS)[number]["id"];

type SectionTabsProps = {
  presentIds: readonly SectionId[];
  currentId: SectionId | null;
  onSelect: (id: SectionId) => void;
};

function SectionTabs({ presentIds, currentId, onSelect }: SectionTabsProps): ReactElement {
  return (
    <nav
      role="tablist"
      aria-label="Settings sections"
      aria-orientation="vertical"
      className="flex w-40 shrink-0 flex-col gap-0.5 border-r border-border bg-sidebar px-2 py-3"
    >
      {SETTING_GROUPS.map((group) => {
        const present = presentIds.includes(group.id);
        const selected = currentId === group.id;
        return (
          <button
            key={group.id}
            type="button"
            role="tab"
            disabled={!present}
            aria-selected={selected}
            className={cn(
              "rounded-md px-2.5 py-1 text-left text-base outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-40",
              selected
                ? "bg-selected font-medium text-foreground"
                : "text-text-muted hover:bg-border/40 hover:text-foreground",
            )}
            onClick={() => onSelect(group.id)}
          >
            {group.title}
          </button>
        );
      })}
    </nav>
  );
}

function useMonospaceFonts(open: boolean, current: string): readonly string[] {
  const [fonts, setFonts] = useState<readonly string[]>([current]);
  useEffect(() => {
    if (!open) {
      return;
    }
    let stale = false;
    void listMonospaceFonts().then((families) => {
      if (!stale) {
        setFonts(families);
      }
    });
    return () => {
      stale = true;
    };
  }, [open]);
  return fonts;
}
