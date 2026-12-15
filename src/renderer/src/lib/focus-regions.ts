const REGION_SELECTORS = [
  "[data-diff-section][aria-expanded='true']:not(:disabled)",
  '[role="tree"][aria-label="Layers"]',
  "[data-comments-panel]",
  "[data-file-tree] input",
  '[role="region"][aria-label="Diff"]',
  "[data-doc-page]",
  "[data-review-history]",
] as const;

export function activeRegionIndex(regions: readonly HTMLElement[], active: Element | null): number {
  if (active === null) {
    return -1;
  }
  return regions.findIndex((region) => region === active || region.contains(active));
}

export function nextRegion(
  regions: readonly HTMLElement[],
  active: Element | null,
  direction: 1 | -1,
): HTMLElement | null {
  if (regions.length === 0) {
    return null;
  }
  const index = activeRegionIndex(regions, active);
  if (index === -1) {
    return (direction === 1 ? regions[0] : regions.at(-1)) ?? null;
  }
  return regions[(index + direction + regions.length) % regions.length] ?? null;
}

export function visibleRegions(root: ParentNode = document): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (const selector of REGION_SELECTORS) {
    const element = root.querySelector<HTMLElement>(selector);
    if (element !== null && element.getClientRects().length > 0) {
      found.push(element);
    }
  }
  return found;
}
