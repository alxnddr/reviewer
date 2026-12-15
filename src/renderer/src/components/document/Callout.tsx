import type { ReactElement } from "react";
import { CircleQuestionMark, Info, Scale, TriangleAlert, type LucideIcon } from "lucide-react";
import type { CalloutTone } from "../../../../shared/document-components";
import { cn } from "@/lib/utils";
import type { TagProps } from "./tags";

function toneLook(tone: CalloutTone): { icon: LucideIcon; ink: string } {
  switch (tone) {
    case "note":
      return { icon: Info, ink: "text-text-muted" };
    case "risk":
      return { icon: TriangleAlert, ink: "text-warning" };
    case "decision":
      return { icon: Scale, ink: "text-primary" };
    case "question":
      return { icon: CircleQuestionMark, ink: "text-text-faint" };
  }
}

function toneLabel(tone: CalloutTone): string {
  switch (tone) {
    case "note":
      return "Note";
    case "risk":
      return "Risk";
    case "decision":
      return "Decision";
    case "question":
      return "Question";
  }
}

export function Callout({ attributes, children }: TagProps<"Callout">): ReactElement {
  const look = toneLook(attributes.tone);
  const Icon = look.icon;
  return (
    <aside className="space-y-1.5 rounded-xl bg-muted px-4 py-3">
      <p className={cn("flex items-center gap-1.5 text-xs font-medium", look.ink)}>
        <Icon aria-hidden="true" className="size-3.5 shrink-0" />
        {toneLabel(attributes.tone)}
      </p>
      {children}
    </aside>
  );
}
