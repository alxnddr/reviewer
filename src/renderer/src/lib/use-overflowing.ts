import { useEffect, useState, type RefObject } from "react";

export function useOverflowing(
  ref: RefObject<HTMLElement | null>,
  contentKey: string | null,
  enabled = true,
): boolean {
  const [overflowing, setOverflowing] = useState(false);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const element = ref.current;
    if (element === null) {
      return;
    }
    const measure = (): void => {
      setOverflowing(element.scrollWidth > element.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, enabled, contentKey]);

  return overflowing;
}
