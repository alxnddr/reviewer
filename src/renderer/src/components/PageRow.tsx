import type { ReactElement } from "react";
import { BookOpen, Gauge } from "lucide-react";
import { assertNever } from "../../../shared/assert";
import type { DocPage } from "@/lib/scroll";
import type { ShortcutId } from "@/lib/shortcuts";
import { RAIL_GLYPH, RailSection } from "@/components/rail";
import { ShortcutHint } from "@/components/ui/kbd";

type PageRowProps = {
  page: DocPage;
  selected: boolean;
  onOpen: () => void;
};

type PageFace = { label: string; icon: ReactElement; shortcut: ShortcutId };

function pageFace(page: DocPage): PageFace {
  switch (page) {
    case "summary":
      return {
        label: "Summary",
        icon: <Gauge aria-hidden="true" className={RAIL_GLYPH} />,
        shortcut: "summary.toggle",
      };
    case "guide":
      return {
        label: "Guide",
        icon: <BookOpen aria-hidden="true" className={RAIL_GLYPH} />,
        shortcut: "guide.toggle",
      };
    default:
      return assertNever(page);
  }
}

export function PageRow({ page, selected, onOpen }: PageRowProps): ReactElement {
  const face = pageFace(page);
  return (
    <RailSection
      expanded={null}
      selected={selected}
      bordered
      onSelect={onOpen}
      aria-current={selected ? "page" : undefined}
      icon={face.icon}
      tooltip={<ShortcutHint id={face.shortcut} />}
    >
      {face.label}
    </RailSection>
  );
}
