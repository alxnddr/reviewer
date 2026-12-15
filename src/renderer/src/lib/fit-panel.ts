import { useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import {
  useGroupRef,
  usePanelRef,
  type GroupImperativeHandle,
  type Layout,
  type LayoutChangedMeta,
  type PanelImperativeHandle,
} from "react-resizable-panels";
import { px } from "./css-pixels";

function naturalHeight(panel: HTMLElement, viewport: HTMLElement, content: HTMLElement): number {
  const chrome = viewport.getBoundingClientRect().top - panel.getBoundingClientRect().top;
  const frame = viewport.offsetHeight - viewport.clientHeight;
  const style = getComputedStyle(viewport);
  const padding = px(style.paddingTop) + px(style.paddingBottom);
  return Math.ceil(chrome + frame + padding + content.offsetHeight);
}

export type FitToContentRefs = {
  viewportRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
};

export type FitToContent = {
  group: {
    elementRef: RefObject<HTMLDivElement | null>;
    groupRef: RefObject<GroupImperativeHandle | null>;
    onLayoutChanged: (layout: Layout, meta: LayoutChangedMeta) => void;
  };
  panel: {
    elementRef: RefObject<HTMLDivElement | null>;
    panelRef: RefObject<PanelImperativeHandle | null>;
  };
  content: FitToContentRefs;
};

type FitToContentOptions = {
  enabled: boolean;
  refitOn?: unknown;
  maxShare?: number;
};

export function useFitToContent({
  enabled,
  refitOn,
  maxShare = 0.5,
}: FitToContentOptions): FitToContent {
  const groupElRef = useRef<HTMLDivElement>(null);
  const panelElRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const groupRef = useGroupRef();
  const panelRef = usePanelRef();
  const pendingRef = useRef(false);

  const fit = useCallback(() => {
    const groupEl = groupElRef.current;
    const panelEl = panelElRef.current;
    const viewport = viewportRef.current;
    const content = contentRef.current;
    const group = groupRef.current;
    const panel = panelRef.current;
    if (
      groupEl === null ||
      panelEl === null ||
      viewport === null ||
      content === null ||
      group === null ||
      panel === null
    ) {
      return;
    }
    if (Object.keys(group.getLayout()).length === 0) {
      return;
    }
    const natural = naturalHeight(panelEl, viewport, content);
    panel.resize(Math.min(natural, groupEl.clientHeight * maxShare));
    pendingRef.current = false;
  }, [groupRef, panelRef, maxShare]);

  useLayoutEffect(() => {
    if (!enabled) {
      return;
    }
    pendingRef.current = true;
    fit();
  }, [enabled, refitOn, fit]);

  const onLayoutChanged = useCallback(
    (_layout: Layout, meta: LayoutChangedMeta) => {
      if (meta.isUserInteraction) {
        pendingRef.current = false;
      } else if (pendingRef.current) {
        fit();
      }
    },
    [fit],
  );

  return useMemo(
    () => ({
      group: { elementRef: groupElRef, groupRef, onLayoutChanged },
      panel: { elementRef: panelElRef, panelRef },
      content: { viewportRef, contentRef },
    }),
    [groupRef, panelRef, onLayoutChanged],
  );
}
