import {
  useDeferredValue,
  useId,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import type { BranchName } from "../../../shared/git";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { InputGroupAddon } from "@/components/ui/input-group";
import { TooltipHint } from "@/components/ui/tooltip";

type BranchFieldProps = {
  label?: string | undefined;
  branches: BranchName[];
  value: BranchName | null;
  onChange: (branch: BranchName) => void;
  icon?: ReactNode | undefined;
  ariaLabel?: string | undefined;
  placeholder?: string | undefined;
  onClear?: (() => void) | undefined;
  action?: ReactNode | undefined;
};

export function BranchField({
  label,
  branches,
  value,
  onChange,
  action,
  icon,
  ariaLabel,
  placeholder = "Select branch",
  onClear,
}: BranchFieldProps): ReactElement {
  const [query, setQuery] = useState("");
  const inputId = useId();
  const deferredQuery = useDeferredValue(query);
  const filter = ComboboxPrimitive.useFilter({ sensitivity: "base", value });
  const filtered = useMemo(
    () => branches.filter((branch) => filter.contains(branch, deferredQuery)),
    [branches, filter, deferredQuery],
  );

  return (
    <div className="flex flex-col gap-1">
      {(label !== undefined || action !== undefined) && (
        <div className="flex h-4 items-center justify-between gap-2">
          {label === undefined ? (
            <span />
          ) : (
            <label htmlFor={inputId} className="text-xs text-text-muted">
              {label}
            </label>
          )}
          {action}
        </div>
      )}
      <Combobox
        items={branches}
        filteredItems={filtered}
        value={value}
        onValueChange={(branch) => {
          if (branch === null) {
            onClear?.();
          } else {
            onChange(branch);
          }
        }}
        onInputValueChange={setQuery}
      >
        <TooltipHint content={value} whenTruncated side="top" align="start">
          <ComboboxInput
            id={inputId}
            placeholder={placeholder}
            showClear={onClear !== undefined}
            className="h-8 text-sm"
            {...(ariaLabel === undefined ? {} : { "aria-label": ariaLabel })}
          >
            {icon === undefined ? null : (
              <InputGroupAddon align="inline-start">{icon}</InputGroupAddon>
            )}
          </ComboboxInput>
        </TooltipHint>
        <ComboboxContent>
          <ComboboxEmpty>No branches match.</ComboboxEmpty>
          <ComboboxList>
            {(branch: BranchName): ReactNode => (
              <ComboboxItem key={branch} value={branch} className="text-sm">
                <TooltipHint content={branch} whenTruncated side="right" align="center">
                  <span className="truncate">{branch}</span>
                </TooltipHint>
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </div>
  );
}
