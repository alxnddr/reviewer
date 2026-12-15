import { useEffect, useState, type CSSProperties, type ReactElement } from "react";
import { ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { clamp } from "../../../../shared/clamp";
import type { NumberRange } from "../../../../shared/settings";
import type { SelectOption } from "@/lib/settings-catalog";

export function SelectControl<Value extends string>({
  value,
  options,
  label,
  onChange,
  optionStyle,
}: {
  value: Value;
  options: readonly SelectOption<Value>[];
  label: string;
  onChange: (value: Value) => void;
  optionStyle?: (value: Value) => CSSProperties;
}): ReactElement {
  const current = options.find((option) => option.value === value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="outline" className="w-52 justify-between" aria-label={label} />}
      >
        <span className="truncate">{current?.label ?? value}</span>
        <ChevronDownIcon className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={4}
        className="max-h-[min(24rem,60vh)] w-auto min-w-52 overflow-y-auto"
      >
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            const chosen = options.find((option) => option.value === next);
            if (chosen !== undefined) {
              onChange(chosen.value);
            }
          }}
        >
          {options.map((option) => (
            <DropdownMenuRadioItem
              key={option.value}
              value={option.value}
              className="min-h-7 whitespace-nowrap"
              style={optionStyle?.(option.value)}
            >
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function useDraft(committed: string): [string, (draft: string) => void] {
  const [draft, setDraft] = useState(committed);
  useEffect(() => {
    setDraft(committed);
  }, [committed]);
  return [draft, setDraft];
}

export function NumberControl({
  value,
  range,
  unit,
  label,
  onChange,
}: {
  value: number;
  range: NumberRange;
  unit: string;
  label: string;
  onChange: (value: number) => void;
}): ReactElement {
  const [draft, setDraft] = useDraft(String(value));

  const commit = (): void => {
    const parsed = Number(draft.trim());
    if (draft.trim() === "" || Number.isNaN(parsed)) {
      setDraft(String(value));
      return;
    }
    const bounded = clamp(parsed, range.min, range.max);
    const decimals = range.step >= 1 ? 0 : Math.max(0, -Math.floor(Math.log10(range.step)));
    const rounded = Number(bounded.toFixed(decimals));
    setDraft(String(rounded));
    if (rounded !== value) {
      onChange(rounded);
    }
  };

  return (
    <InputGroup className="w-32">
      <InputGroupInput
        type="number"
        inputMode="decimal"
        min={range.min}
        max={range.max}
        step={range.step}
        value={draft}
        aria-label={label}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            event.stopPropagation();
            setDraft(String(value));
          }
        }}
      />
      <InputGroupAddon align="inline-end">{unit}</InputGroupAddon>
    </InputGroup>
  );
}

export function FontControl({
  value,
  fonts,
  label,
  onChange,
}: {
  value: string;
  fonts: readonly string[];
  label: string;
  onChange: (value: string) => void;
}): ReactElement {
  const options: readonly SelectOption<string>[] = (
    fonts.includes(value) ? fonts : [...fonts, value]
  ).map((family) => ({ value: family, label: family }));
  return (
    <SelectControl
      value={value}
      options={options}
      label={label}
      onChange={onChange}
      optionStyle={(family) => ({ fontFamily: `"${family}", monospace` })}
    />
  );
}

export function BooleanControl({
  value,
  label,
  onChange,
  disabled = false,
}: {
  value: boolean;
  label: string;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}): ReactElement {
  return (
    <Switch checked={value} aria-label={label} disabled={disabled} onCheckedChange={onChange} />
  );
}

export function TextControl({
  value,
  placeholders,
  maxLength,
  label,
  onChange,
}: {
  value: string;
  placeholders: readonly string[];
  maxLength: number;
  label: string;
  onChange: (value: string) => void;
}): ReactElement {
  const [draft, setDraft] = useDraft(value);

  const commit = (): void => {
    if (draft.trim() === "") {
      setDraft(value);
      return;
    }
    if (draft !== value) {
      onChange(draft);
    }
  };

  return (
    <div className="flex w-full flex-col gap-1.5">
      <Textarea
        value={draft}
        // Past the schema's cap the stored value reads back as unset.
        maxLength={maxLength}
        aria-label={label}
        spellCheck={false}
        // No ligatures: Geist Mono joins " --" and hides the space.
        className="min-h-20 font-mono text-code leading-5 [font-variant-ligatures:none] md:text-code"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.metaKey) {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            event.stopPropagation();
            setDraft(value);
          }
        }}
      />
      <p className="flex items-center text-xs text-text-muted">
        <span className="flex flex-1 flex-wrap gap-1.5">
          {placeholders.map((placeholder) => (
            <span
              key={placeholder}
              className="rounded-sm bg-field px-1.5 py-px font-mono text-2xs text-text-muted"
            >
              {placeholder}
            </span>
          ))}
        </span>
        {draft.length > maxLength * 0.9 && <span>{maxLength - draft.length} characters left</span>}
      </p>
    </div>
  );
}
