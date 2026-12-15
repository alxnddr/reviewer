import type { ReactElement } from "react";
import { cn } from "@/lib/utils";

type FieldLine = readonly [indent: number, width: number, tone: "context" | "add" | "del"];

const FIELD: readonly FieldLine[] = [
  [0, 34, "context"],
  [0, 46, "context"],
  [1, 62, "context"],
  [1, 38, "context"],
  [2, 54, "context"],
  [2, 31, "del"],
  [2, 44, "del"],
  [2, 49, "add"],
  [2, 36, "add"],
  [2, 58, "add"],
  [1, 27, "context"],
  [1, 40, "context"],
  [0, 18, "context"],
  [0, 12, "context"],
  [0, 51, "context"],
  [1, 43, "context"],
  [1, 66, "context"],
  [2, 39, "context"],
  [2, 47, "del"],
  [2, 55, "add"],
  [2, 32, "add"],
  [1, 33, "context"],
  [1, 60, "context"],
  [1, 24, "context"],
  [0, 22, "context"],
  [0, 15, "context"],
  [0, 57, "context"],
  [1, 41, "context"],
  [1, 50, "context"],
  [2, 64, "context"],
  [2, 29, "add"],
  [2, 45, "add"],
  [2, 38, "add"],
  [1, 37, "context"],
  [1, 52, "context"],
  [0, 25, "context"],
  [0, 19, "context"],
  [0, 48, "context"],
  [1, 59, "context"],
  [1, 34, "del"],
  [1, 42, "del"],
  [2, 56, "context"],
  [2, 30, "context"],
  [2, 44, "context"],
  [1, 28, "context"],
  [1, 61, "context"],
  [0, 20, "context"],
  [0, 13, "context"],
  [0, 53, "context"],
  [1, 35, "context"],
  [1, 47, "add"],
  [1, 58, "add"],
  [2, 26, "context"],
  [2, 49, "context"],
  [2, 36, "context"],
  [2, 63, "context"],
  [1, 31, "del"],
  [1, 43, "context"],
  [0, 23, "context"],
  [0, 55, "context"],
  [1, 39, "context"],
  [1, 46, "context"],
  [2, 33, "context"],
  [2, 51, "context"],
  [1, 29, "context"],
  [0, 17, "context"],
];

const BAND: Record<FieldLine[2], string> = {
  context: "",
  add: "bg-diff-add-bg",
  del: "bg-diff-del-bg",
};

const INK: Record<FieldLine[2], string> = {
  context: "bg-foreground/14",
  add: "bg-diff-add-fg/30",
  del: "bg-diff-del-fg/30",
};

export function DiffField(): ReactElement {
  return (
    <div aria-hidden="true" className="absolute inset-0 overflow-hidden bg-background">
      <div className="absolute -top-1/4 -left-[5%] size-[45vw] rounded-full bg-diff-add-fg/10 blur-[120px]" />
      <div className="absolute -right-[5%] -bottom-1/4 size-[42vw] rounded-full bg-diff-del-fg/8 blur-[120px]" />
      <div className="absolute inset-0 [mask-image:radial-gradient(105%_90%_at_50%_45%,#000_12%,transparent_70%)]">
        <div className="mx-auto flex min-h-full w-[min(60rem,88%)] flex-col justify-center gap-[2px] py-6 opacity-60 dark:opacity-45">
          {FIELD.map(([indent, width, tone], index) => (
            <div
              key={index}
              className={cn(
                "flex h-2.5 shrink-0 items-center rounded-[2px] px-2",
                tone !== "context" && BAND[tone],
              )}
            >
              <span
                className={cn("h-[3px] rounded-full", INK[tone])}
                style={{ marginLeft: `${indent * 1.1}rem`, width: `${width}%` }}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
