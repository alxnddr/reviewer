import { useLayoutEffect, type DependencyList } from "react";

type ScrollIntoViewByIdOptions = ScrollIntoViewOptions & {
  when?: (element: HTMLElement) => boolean;
};

export function useScrollIntoViewById(
  id: string | null,
  options: ScrollIntoViewByIdOptions,
  deps: DependencyList,
): void {
  // oxlint-disable react-hooks/exhaustive-deps -- the caller's list is the whole point:
  useLayoutEffect(() => {
    if (id === null) {
      return;
    }
    const element = document.getElementById(id);
    if (element === null) {
      return;
    }
    const { when, ...scroll } = options;
    if (when !== undefined && !when(element)) {
      return;
    }
    element.scrollIntoView(scroll);
  }, deps);
}
