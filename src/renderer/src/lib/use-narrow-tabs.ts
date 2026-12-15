import { useEffect, useState, type RefObject } from "react";
import { px } from "@/lib/css-pixels";
import { narrowTabs } from "@/lib/tab-narrow";

const NARROW_TAB_PX = 76;

const TAB_CHROME_PX = 38;

const NO_TABS: ReadonlySet<string> = new Set();

function nameWidth(tab: HTMLElement): number {
  const title = tab.querySelector("[data-tab-title]");
  if (title === null) {
    return 0;
  }
  const text = document.createRange();
  text.selectNodeContents(title);
  return text.getBoundingClientRect().width;
}

function sameMembers(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

function narrowTabIds(strip: HTMLElement, box: HTMLElement, filler: HTMLElement): Set<string> {
  const tabs = [...strip.querySelectorAll<HTMLElement>("[data-tab]")];
  const first = tabs[0];
  if (first === undefined) {
    return new Set();
  }
  const tabStyle = getComputedStyle(first);
  const geometry = {
    floor: px(tabStyle.minWidth),
    cap: px(tabStyle.maxWidth),
    gap: px(getComputedStyle(strip).columnGap),
    narrowBelow: NARROW_TAB_PX,
  };
  const room =
    box.getBoundingClientRect().width +
    filler.getBoundingClientRect().width -
    px(getComputedStyle(filler).minWidth);
  const asked = tabs.map((tab) => nameWidth(tab) + TAB_CHROME_PX);
  const answer = narrowTabs(asked, room, geometry);
  return new Set(tabs.flatMap((tab, index) => (answer[index] === true ? [tab.id] : [])));
}

export function useNarrowTabs(
  stripRef: RefObject<HTMLDivElement | null>,
  fillerRef: RefObject<HTMLDivElement | null>,
  layoutKey: string,
): ReadonlySet<string> {
  const [narrow, setNarrow] = useState<ReadonlySet<string>>(NO_TABS);
  // Measured, not a container query: size containment would collapse a content-sized tab to its floor.
  useEffect(() => {
    const strip = stripRef.current;
    const box = strip?.parentElement;
    const filler = fillerRef.current;
    if (strip === null || box === null || box === undefined || filler === null) {
      return;
    }
    const measure = (): void => {
      const next = narrowTabIds(strip, box, filler);
      setNarrow((previous) => (sameMembers(previous, next) ? previous : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(filler);
    for (const tab of strip.querySelectorAll("[data-tab]")) {
      observer.observe(tab);
    }
    return () => observer.disconnect();
  }, [stripRef, fillerRef, layoutKey]);
  return narrow;
}
