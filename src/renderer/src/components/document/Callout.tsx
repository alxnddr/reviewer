import type { ReactElement } from "react";
import { CircleQuestionMark, Info, Scale, TriangleAlert, type LucideIcon } from "lucide-react";
import type { CalloutTone } from "../../../../shared/document-components";
import { cn } from "@/lib/utils";
import type { TagProps } from "./tags";

// `<Callout tone="…">` — a boxed aside in the document's prose. The author chooses that there
// is one and what kind it is; everything about how it looks is the app's, so a review written
// by one agent and a review written by another put the same weight on the same kind of aside.
//
// Drawn out of the existing ramp, no new token (`design/README.md` is emphatic that the palette
// is hand-maintained): an even hairline frame on the faint tinted ground quoted code already
// uses, and a heading line — the tone's icon and its word, in the tone's ink. The frame is what
// makes it read as an aside; the heading is what says which kind, by shape and word as well as
// colour — a tone is never colour alone. There is deliberately no coloured left rule: a first cut
// had one, and a thick accent stripe down one side of a card is the stock tell of generated
// front-end, which the reader named as such. The tone's colour lives only in the heading. `--warning` is what drift is drawn in
// elsewhere, so a risk takes it; a decision takes the primary ink, because it is the one aside
// that hands the reader something to do — a call they have to make, as the reserved comment tag
// `decision` means (`CALLOUT_TONES` says why the two were aligned; a choice the change already
// made is a note); a note and a question stay in the neutral inks, the question a step fainter
// because it is the one the author is *not* asserting.

/** Tone → its icon and the ink of its heading. A `switch` with no `default`, so a fifth tone
 * added to the catalog is a compile error here rather than an unstyled callout. */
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

/** The label a tone prints — the app's word for the kind, capitalised as the app's own words
 * on chips are (`Skim`, `Outdated`). */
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
    <aside className="space-y-1.5 rounded-lg border border-border bg-border/20 px-3.5 py-2.5">
      <p className={cn("flex items-center gap-1.5 text-xs font-medium", look.ink)}>
        <Icon aria-hidden="true" className="size-3.5 shrink-0" />
        {toneLabel(attributes.tone)}
      </p>
      {children}
    </aside>
  );
}
