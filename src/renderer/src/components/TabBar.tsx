import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipHint,
  TooltipTrigger,
  TOOLTIP_DELAY_MS,
} from "@/components/ui/tooltip";
import { ShortcutHint } from "@/components/ui/kbd";
import { tabHint, tabNames, type TabSubject } from "@/lib/tab-name";
import { useOverflowing } from "@/lib/use-overflowing";
import { useScrollIntoViewById } from "@/lib/use-scroll-into-view";
import { px } from "@/lib/css-pixels";
import { narrowTabs } from "@/lib/tab-narrow";
import { cn } from "@/lib/utils";
import { clamp } from "../../../shared/clamp";
import type { SessionId } from "../../../shared/session";
import {
  activeTabStop,
  sameTabStop,
  useReviewStore,
  type SessionSlice,
  type TabStop,
} from "@/stores/review";

// Hand-built tablist. Not because Base UI's Tabs cannot render the shape: a tab
// defaults to a native button, which cannot legally contain the per-tab close, but
// `<Tabs.Tab nativeButton={false} render={<div />} />` opts out of that and has Base UI
// re-apply the activation behaviour the native element was carrying (the role is `tab`
// either way). What it does not give is the rest of this file — the drag reorder,
// the per-tab container query and the clipped-name fade, and a Root/Panel pairing that
// assumes the tabs own their panel, where here the "panel" is the whole app surface
// driven by activeSessionId. Focused tab == active tab (roving tabindex,
// switch-on-move), so keyboard handling lives on the tablist; ⌘1…9 / ⌃Tab / ⌘W arrive
// through the native menu, not DOM handlers.
//
// A tab is as wide as its name, up to a cap: a strip of short names stays short instead of
// every tab padding out to one fixed width, and a long name stops at the cap and fades.
// Crowding is absorbed by the tabs, not by the strip: they shrink together toward a floor,
// so the strip only scrolls once even the floor won't fit. Because widths differ, the drag
// reads each tab's own width rather than one pitch for all (`DragState.widths`). The
// geometry that can't be utilities (separators, the clipped-name fade, the narrow tab that
// drops its close button) is the `[data-tab]` block in index.css.
//
// A tab is named after what is inside it, not after the folder it came from — see
// `lib/tab-name.ts` for why, and for how two tabs that would say the same thing are told
// apart. The strip is named as a set, so the naming happens here rather than per tab.
//
// Not every tab is a session: `+` (and ⌘T) opens a start tab, a renderer-only stop that can
// sit anywhere in the strip, be dragged like any other, and is replaced in place by whatever
// review is opened from it (see `tabs` / `claimStartTabSlot` in the store). So the strip is one
// ordered list of stops here, and the two kinds differ only in what they are about — the box,
// the width, the compression, the drag and the keyboard are the same code for both.

/** Slop before a press becomes a drag, so a click with an unsteady hand still
 * reads as a click. */
const DRAG_THRESHOLD_PX = 4;

/** Below this a tab drops its close button: past it the button costs more of the name than it
 * returns — the name is the tab's only identity, and ⌘W and middle-click still close. */
const NARROW_TAB_PX = 76;

/** Everything in a resting tab's width but its name: pl-2.5 (10px), pr-7.5 (30px, which holds
 * the close button) and a 1px border either side. Kept beside the class list it mirrors. */
const TAB_CHROME_PX = 42;

/** The element id a stop's tab carries. Kept apart by kind so a start tab and a session can
 * never collide, and always looked up with `getElementById` — a session id is a uuid and a
 * start id has a `-` in it, neither of which is safe to splice into a selector. */
function tabDomId(stop: TabStop): string {
  return `${stop.kind}-tab-${stop.id}`;
}

function moved<T>(items: T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  if (item !== undefined) {
    next.splice(to, 0, item);
  }
  return next;
}

/** What the naming rule is given about one session. A review contributes its authored title
 * and its head ref; a plain repository session contributes neither, which is what makes it
 * fall back to the repository's own name. */
function tabSubject(slice: SessionSlice): TabSubject {
  const review = slice.reviewOrigin;
  return {
    repoName: slice.repo.name,
    repoPath: slice.repo.path,
    title: review === null ? null : (slice.overview?.title ?? null),
    base: review?.base ?? null,
    head: review?.head ?? null,
    pr: review?.pr ?? null,
  };
}

/** True while a tab is not wholly inside the scrollable strip — the gate on the
 * activation scroll below. Only a clipped tab scrolls: an unconditional nudge leaves
 * the strip resting a few px in. */
function clippedInStrip(tab: HTMLElement): boolean {
  const strip = tab.closest('[role="tablist"]');
  if (strip === null) {
    return false;
  }
  const tabRect = tab.getBoundingClientRect();
  const stripRect = strip.getBoundingClientRect();
  return tabRect.left < stripRect.left || tabRect.right > stripRect.right;
}

/** How long the reveal ring stands on a tab an open request landed on. Long enough to be
 * seen after the eye has travelled from the start screen's list up to the strip; short
 * enough that it is clearly a flash and not a new resting state the tab has taken on. */
const REVEAL_MS = 1200;

/** The session to ring right now, or null. Driven off the store's nonce rather than its id,
 * so asking twice for the same already-open review flashes twice — the `useCopiedFlash`
 * idiom, and for the same reason: the reader pressed twice and is owed two answers. The
 * mount-seeded ref matters as much here, or a strip remounting (a window reopening, a
 * hot reload) would replay a reveal for a click made long ago.
 *
 * Two effects, not one, and that split is load-bearing: under StrictMode the first is
 * invoked twice, and a timer started inside it would be cleared by the first pass's cleanup
 * and never restarted by the second, which the ref sends straight to the early return. So
 * the ref-guarded effect only *records* the reveal and the timer hangs off the state it
 * sets — the exact shape `useCopyFeedback` uses, and the reason it works. */
function useRevealedTab(): SessionId | null {
  const revealed = useReviewStore((state) => state.revealedSession);
  const [shown, setShown] = useState<{ id: SessionId; nonce: number } | null>(null);
  const seen = useRef(revealed?.nonce ?? null);

  useEffect(() => {
    if (revealed === null || revealed.nonce === seen.current) {
      return;
    }
    seen.current = revealed.nonce;
    setShown(revealed);
  }, [revealed]);

  useEffect(() => {
    if (shown === null) {
      return;
    }
    const timer = window.setTimeout(() => setShown(null), REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);

  return shown?.id ?? null;
}

/** Everything both kinds of tab share: the box, its states, and its close affordance. The
 * two differ only in what they are about, so they differ only in what they pass here. */
function TabShell({
  domId,
  name,
  hint,
  active,
  focusStop,
  closeLabel,
  dragOffset,
  dragging,
  revealed,
  narrow,
  onActivate,
  onClose,
  onPointerDown,
}: {
  domId: string;
  name: string;
  hint: ReactNode;
  active: boolean;
  /** Roving-tabindex holder. Usually the active tab; falls back to the first
   * tab when nothing is active (a salvaged store can null the pointer while
   * keeping sessions), so the strip never becomes keyboard-unreachable. */
  focusStop: boolean;
  closeLabel: string;
  /** Live horizontal offset while this tab is the one being dragged, else null. */
  dragOffset: number | null;
  /** True for the moment after an open request landed on this tab because its review was
   * already open. One tab per artifact means that click adds nothing to the strip, and a
   * click with no visible result reads as a click that failed — so the tab it went to says
   * "here, this one" itself. */
  revealed: boolean;
  /** True while *any* tab is being dragged — suppresses tooltips strip-wide, so
   * a drag passing under a resting tab can't summon its popup. */
  dragging: boolean;
  /** True while crowding leaves this tab too narrow to spare its close button. Decided for the
   * whole strip at once (`useNarrowTabs`), since how far one tab is squeezed depends on all —
   * and never true for the active tab, which always keeps its button: with every tab at the
   * strip's floor, a rule that spared none left the reader no pointer way to close anything. A
   * narrow inactive tab still shows its button on hover, over the faded end of its name
   * (index.css), so it never changes width under the pointer. */
  narrow: boolean;
  onActivate: () => void;
  onClose: () => void;
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
}): ReactElement {
  const nameRef = useRef<HTMLSpanElement>(null);
  // Drives the fade — a name is only faded when there is actually something cut off,
  // so a comfortable strip shows hard-edged names. Re-measured on every resize, which
  // is what shrinking tabs produce as siblings open and close.
  const clipped = useOverflowing(nameRef, name);

  return (
    // The hover delay rides on the trigger, not a shared provider: a provider
    // spanning the strip has the tabs contend for one active trigger, and the
    // winner closes the tooltip that just opened (reason "none") before it can
    // ever mount.
    <Tooltip disabled={dragging}>
      <TooltipTrigger
        delay={TOOLTIP_DELAY_MS}
        // The id belongs on the trigger, not on the rendered element: Base UI
        // registers its active trigger by id, and overriding that id on the
        // element leaves it unable to find the trigger again — it then closes
        // the tooltip it just opened, before it can mount.
        id={domId}
        render={
          <div
            role="tab"
            data-tab
            // Read by the sibling-aware separator rules in index.css, which can't
            // see React state — a tab has to know whether the tab *before* it is
            // filled.
            data-active={active}
            data-narrow={narrow}
            aria-selected={active}
            // Every tab controls the same region: the "panel" a tab switches is the whole
            // app surface driven by activeSessionId, not a pane of its own (see the module
            // comment above) — so this is the one id every tab points at, matching
            // AppShell's `<main id="app-content">`.
            aria-controls="app-content"
            tabIndex={focusStop ? 0 : -1}
            onClick={onActivate}
            onPointerDown={onPointerDown}
            onAuxClick={(event: MouseEvent<HTMLDivElement>) => {
              if (event.button === 1) {
                onClose();
              }
            }}
            style={
              dragOffset === null
                ? undefined
                : // Rides above its neighbours so it reads as lifted off the strip
                  // while they close the gap behind it.
                  { transform: `translateX(${dragOffset}px)`, zIndex: 1 }
            }
            className={cn(
              // A tab is its content's width (w-auto: the name plus padding), capped at
              // max-w-48, and min-w-14 is the floor it will shrink to before the strip
              // gives up and scrolls. Without the cap two tabs with long names would split
              // the whole title bar between them; without the floor tabs crush to nothing.
              // The right padding always holds the close button's room (pr-7.5 = px-2.5 +
              // the button), so a tab is the same width hovered or not — reserving it only
              // on hover would make a content-sized tab grow under the pointer and shove
              // its neighbours. A narrow tab gives the padding back and draws the button over
              // its name only while hovered or focused (index.css).
              // border+bg-clip-padding mirror the shared Button's fill geometry so
              // a filled tab and the adjacent plus button paint the same
              // 30px-in-32px region — without it the tab's full-bleed fill reads
              // ~2px taller.
              "group relative flex h-8 w-auto max-w-48 min-w-14 shrink items-center rounded-md border border-transparent bg-clip-padding pr-7.5 pl-2.5 outline-none select-none",
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              // Active tab wears the one shared selection fill (bg-selected); hover
              // sits a neutral step below so a hovered tab never reads as the active
              // one. Hovered ink promotes one step because muted-on-wash fails AA in
              // light.
              active
                ? "bg-selected text-foreground"
                : "text-text-muted hover:bg-border/30 hover:text-foreground/80",
              dragOffset !== null && "cursor-grabbing",
              // A ring rather than a colour change: the tab under it may be active or
              // inactive, and only an outline reads the same over both fills. It rides the
              // same `ring` token focus uses, at the same inset, so the strip has one
              // vocabulary for "look here" instead of two.
              revealed && "ring-2 ring-ring ring-inset",
            )}
          />
        }
      >
        <span
          ref={nameRef}
          data-tab-title
          data-clipped={clipped}
          // Sans, not mono: a tab names its review the way the chrome around it
          // names things — mono is reserved for machine text (refs, paths, code).
          className="min-w-0 flex-1 overflow-hidden text-xs whitespace-nowrap"
        >
          {name}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          data-tab-close
          // ⌘W is the keyboard path to close; the pointer affordance stays out of
          // the tab order so tabbing through the strip never lands inside a tab.
          tabIndex={-1}
          aria-label={closeLabel}
          onClick={(event) => {
            event.stopPropagation();
            onClose();
          }}
          className={cn(
            // Lifted out of the flow into the tab's reserved right padding, so it
            // never moves the name; a narrow tab takes the padding back and shows it only
            // under the pointer or focus, over its name's faded end (index.css).
            "absolute right-1 size-5",
            // The dark: twin is required: the ghost variant's dark:hover:bg-muted/50
            // is a separate tailwind-merge group, so hover:bg-border alone loses
            // the cascade in dark and the affordance would darken below its fill.
            "hover:bg-border dark:hover:bg-border",
            !active && "invisible group-hover:visible group-focus-visible:visible",
          )}
        >
          <XIcon className="size-3" />
        </Button>
      </TooltipTrigger>
      {/* The strip trades the full name away as it compresses, so this is where the
          name is recoverable — and the second line is what the name itself cannot say. */}
      <TooltipContent side="bottom" align="start">
        <div className="flex flex-col gap-0.5">
          <span>{name}</span>
          <span className="text-background/70">{hint}</span>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

/** The in-flight drag. Kept in a ref, not state: pointermove writes to it on
 * every frame and only the offset needs to re-render. `index` and `originX`
 * track the tab's *current* slot, both re-based each time it swaps, so the
 * offset stays within one slot's width however far the pointer travels. */
type DragState = {
  stop: TabStop;
  pointerId: number;
  originX: number;
  index: number;
  /** Each tab's width in the strip's current order, read once when the press lands. Tabs are
   * as wide as their names, so the distance the dragged tab moves when it swaps is its
   * neighbour's width, not one shared pitch; reordering does not change any tab's width
   * (flex shrinks each by its own basis, whatever the order), so the list is permuted with
   * the tabs rather than re-measured mid-drag. */
  widths: number[];
  /** The strip's gap between tabs, read off the first two. */
  gap: number;
};

/** The element ids of the tabs too narrow to spare their close button, decided for the whole
 * strip by `lib/tab-narrow.ts` (its header says why the inputs are only what the answer cannot
 * move). This hook is the measuring half: each tab's width with its button (its name, read off a
 * Range over the text because the span is `flex-1` and its box is whatever the tab gave it, plus
 * `TAB_CHROME_PX`), the strip's floor, cap and gap off the laid-out elements, and the room.
 *
 * The room is the strip's width plus what the trailing filler holds over its own minimum. The
 * filler is the strip's sibling in this component, so that sum is the room the title bar leaves
 * the strip whether the tabs fill it (the filler at its minimum) or not (the strip at its content
 * width) — and a tab dropping its button only moves width between the two.
 *
 * Measured, not a container query: a query container's width is computed without its content
 * (`container-type: inline-size` is size containment), so a content-sized tab that was one would
 * collapse to its floor. */
function useNarrowTabs(
  stripRef: RefObject<HTMLDivElement | null>,
  fillerRef: RefObject<HTMLDivElement | null>,
  layoutKey: string,
): ReadonlySet<string> {
  const [narrow, setNarrow] = useState<ReadonlySet<string>>(NO_TABS);
  useEffect(() => {
    const strip = stripRef.current;
    const box = strip?.parentElement;
    const filler = fillerRef.current;
    if (strip === null || box === null || box === undefined || filler === null) {
      return;
    }
    const measure = (): void => {
      const tabs = [...strip.querySelectorAll<HTMLElement>("[data-tab]")];
      const first = tabs[0];
      if (first === undefined) {
        setNarrow(NO_TABS);
        return;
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
      const next = new Set(tabs.flatMap((tab, index) => (answer[index] === true ? [tab.id] : [])));
      setNarrow((previous) => (sameMembers(previous, next) ? previous : next));
    };
    measure();
    // The room moves with the title bar (a window resize, the sidebar toggle coming and going),
    // and a name's width with its font loading; each moves one of these boxes.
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

const NO_TABS: ReadonlySet<string> = new Set();

/** The width of a tab's name as set, however much of it the tab shows. */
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

/** One tab per stop in the title-bar chrome — a session, or a start screen. Switching only
 * moves `activeSessionId` / `activeStartTabId`, so per-session state survives untouched. The
 * strip is the `no-drag` island — the title bar around it keeps dragging the window. */
export function TabBar(): ReactElement {
  // Reactive to which sessions exist, not to their contents. `setSlice` (review/slice.ts)
  // reallocates a fresh top-level `sessions` record on every write to any session, so
  // subscribing to the record itself re-rendered every tab on every slice mutation
  // anywhere in the app — up to 60 Hz while dragging the commit brush. `tabSubject` and
  // `tabHint` below only read fields (`repo`, `reviewOrigin`, `overview`) that are fixed
  // at session creation and never rewritten in place, so reading the record's current
  // snapshot straight off the store, rather than subscribing to it, stays correct — this
  // only needs to re-render when a session actually opens or closes. If any of those three
  // ever becomes writable on a live session, the tab label goes stale instead of updating,
  // because the key set hasn't changed: project the label strings into this selector then.
  useReviewStore(useShallow((state) => Object.keys(state.sessions)));
  const tabs = useReviewStore((state) => state.tabs);
  const activeSessionId = useReviewStore((state) => state.activeSessionId);
  const activeStartTabId = useReviewStore((state) => state.activeStartTabId);
  const activateSession = useReviewStore((state) => state.activateSession);
  const activateStartTab = useReviewStore((state) => state.activateStartTab);
  const closeSession = useReviewStore((state) => state.closeSession);
  const reorderTabs = useReviewStore((state) => state.reorderTabs);
  const openStartTab = useReviewStore((state) => state.openStartTab);
  const closeStartTab = useReviewStore((state) => state.closeStartTab);
  const revealedId = useRevealedTab();
  const sessions = useReviewStore.getState().sessions;

  // Named as a set, and only the sessions take part: `tabNames` disambiguates against the other
  // *reviews* in the strip, and every start tab is called the same thing on purpose.
  const slices = tabs.flatMap((stop) => (stop.kind === "session" ? (sessions[stop.id] ?? []) : []));
  const names = new Map(
    tabNames(slices.map((slice) => tabSubject(slice))).map((name, index) => [
      slices[index]?.id ?? "",
      name,
    ]),
  );
  const current = activeTabStop({ activeStartTabId, activeSessionId });
  const activeIndex = current === null ? -1 : tabs.findIndex((stop) => sameTabStop(stop, current));
  // With nothing active at all, the first tab holds the strip's one tab stop.
  const focusIndex = activeIndex === -1 ? 0 : activeIndex;

  const stripRef = useRef<HTMLDivElement>(null);
  const fillerRef = useRef<HTMLDivElement>(null);
  // What the narrow decision is re-measured on besides a resize: which tabs there are, and the
  // names they carry, which change a tab's ask without always resizing anything observed.
  const layoutKey = tabs
    .map((stop) =>
      stop.kind === "start" ? tabDomId(stop) : `${tabDomId(stop)}:${names.get(stop.id) ?? ""}`,
    )
    .join("\n");
  const narrow = useNarrowTabs(stripRef, fillerRef, layoutKey);
  const [clipped, setClipped] = useState({ start: false, end: false });
  const dragRef = useRef<DragState | null>(null);
  const [drag, setDrag] = useState<{ stop: TabStop; offset: number } | null>(null);

  useEffect(() => {
    // Each edge fades only while tabs are actually hidden past it. Fading both
    // whenever the strip *can* scroll would dim the first tab of a strip resting
    // at position zero, which reads as a rendering fault rather than an edge.
    const strip = stripRef.current;
    if (strip === null) {
      return;
    }
    const measure = (): void => {
      // Sub-pixel strip widths make an exact comparison flicker at the ends.
      const overflow = strip.scrollWidth - strip.clientWidth;
      setClipped({
        start: strip.scrollLeft > 1,
        end: overflow > 1 && strip.scrollLeft < overflow - 1,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    strip.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      strip.removeEventListener("scroll", measure);
    };
  }, [tabs.length]);

  // Activation from anywhere (click, menu ⌘n, a re-opened duplicate, a start tab) must
  // keep the active tab visible inside the scrollable strip. Keyed on the two ids `current`
  // is built from rather than on `current`, which is a fresh object every render.
  useScrollIntoViewById(
    current === null ? null : tabDomId(current),
    { block: "nearest", inline: "nearest", when: clippedInStrip },
    [activeSessionId, activeStartTabId],
  );

  /** Show a stop and take the keyboard with it. */
  const activate = (stop: TabStop): void => {
    if (stop.kind === "start") {
      activateStartTab(stop.id);
    } else {
      activateSession(stop.id);
    }
    document.getElementById(tabDomId(stop))?.focus();
  };

  /** Show the stop at `index`, for the arrow keys. */
  const activateAt = (index: number): void => {
    const target = tabs[index];
    if (target !== undefined) {
      activate(target);
    }
  };

  /** ⌥⇧←/→: the keyboard's path to what a drag does with the pointer — move the
   * focused stop one slot over and keep the keyboard on it. Focused tab == active tab
   * here (see the module comment), so this always moves the one the reader is on. */
  const moveFocused = (delta: number): void => {
    const target = clamp(focusIndex + delta, 0, tabs.length - 1);
    if (target === focusIndex) {
      return;
    }
    const stop = tabs[focusIndex];
    if (stop === undefined) {
      return;
    }
    reorderTabs(moved(tabs, focusIndex, target));
    document.getElementById(tabDomId(stop))?.focus();
  };

  /** Pointer closes only: the close button unmounts with its tab, so DOM focus
   * would drop to body; hand it to whichever tab ends up focused. */
  const closeFromPointer = (stop: TabStop): void => {
    if (stop.kind === "start") {
      closeStartTab(stop.id);
    } else {
      closeSession(stop.id);
    }
    const state = useReviewStore.getState();
    const next = activeTabStop(state);
    if (next !== null) {
      document.getElementById(tabDomId(next))?.focus();
    }
  };

  const onTabPointerDown = (event: PointerEvent<HTMLDivElement>, stop: TabStop): void => {
    // The close button is a press target of its own, and a middle click is a
    // close gesture — neither should arm a drag.
    if (event.button !== 0 || (event.target as HTMLElement).closest("[data-tab-close]") !== null) {
      return;
    }
    if (stop.kind === "start") {
      activateStartTab(stop.id);
    } else {
      activateSession(stop.id);
    }

    const strip = stripRef.current;
    const elements = strip === null ? [] : [...strip.querySelectorAll<HTMLElement>("[data-tab]")];
    const index = elements.findIndex((tab) => tab.id === tabDomId(stop));
    if (index === -1 || elements.length < 2) {
      return;
    }
    // Widths and gap straight off the laid-out strip, so they stay honest however far
    // the tabs have compressed or whatever the gap is set to.
    const rects = elements.map((tab) => tab.getBoundingClientRect());
    const first = rects[0];
    const second = rects[1];
    const gap = first !== undefined && second !== undefined ? second.left - first.right : -1;
    if (gap < 0) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      stop,
      pointerId: event.pointerId,
      originX: event.clientX,
      index,
      widths: rects.map((rect) => rect.width),
      gap,
    };
  };

  const onTabPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const state = dragRef.current;
    if (state === null || event.pointerId !== state.pointerId) {
      return;
    }
    const offset = event.clientX - state.originX;
    if (drag === null && Math.abs(offset) < DRAG_THRESHOLD_PX) {
      return;
    }
    // Swap with a neighbour once the tab has travelled past half of that neighbour's
    // width — as many times as one move carries it, for a fast flick. Each swap
    // re-bases onto the new slot, which sits one neighbour-width (plus the gap) along,
    // so the tab keeps tracking the pointer rather than jumping the moment it swaps.
    let index = state.index;
    let widths = state.widths;
    let travelled = offset;
    for (;;) {
      const next = widths[index + 1];
      const previous = widths[index - 1];
      if (next !== undefined && travelled > (next + state.gap) / 2) {
        widths = moved(widths, index, index + 1);
        travelled -= next + state.gap;
        index += 1;
      } else if (previous !== undefined && travelled < -(previous + state.gap) / 2) {
        widths = moved(widths, index, index - 1);
        travelled += previous + state.gap;
        index -= 1;
      } else {
        break;
      }
    }
    if (index !== state.index) {
      const stops = useReviewStore.getState().tabs;
      reorderTabs(moved(stops, state.index, clamp(index, 0, stops.length - 1)));
      state.originX = event.clientX - travelled;
      state.index = index;
      state.widths = widths;
    }
    setDrag({ stop: state.stop, offset: event.clientX - state.originX });
  };

  const onTabPointerUp = (event: PointerEvent<HTMLDivElement>): void => {
    const state = dragRef.current;
    if (state === null || event.pointerId !== state.pointerId) {
      return;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setDrag(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // ⌥⇧ exactly — not ⌘⌥⇧ or ⌃⌥⇧, which the sheet does not claim and which a reader
    // holding either of those for some other reason should not silently reorder a tab.
    const moveChord = event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey;
    switch (event.key) {
      case "ArrowLeft":
        event.preventDefault();
        if (moveChord) {
          moveFocused(-1);
        } else {
          activateAt(Math.max(focusIndex - 1, 0));
        }
        break;
      case "ArrowRight":
        event.preventDefault();
        if (moveChord) {
          moveFocused(1);
        } else {
          activateAt(Math.min(focusIndex + 1, tabs.length - 1));
        }
        break;
      case "Home":
        event.preventDefault();
        activateAt(0);
        break;
      case "End":
        event.preventDefault();
        activateAt(tabs.length - 1);
        break;
      default:
        break;
    }
  };

  return (
    // flex-1 on a zero basis: this box is what the title bar leaves between its fixed controls,
    // whatever the tabs hold, which is what lets `useNarrowTabs` read the strip's room. Only the
    // strip and `+` refuse the window drag; the filler after them keeps it.
    <div className="flex min-w-0 flex-1 items-center gap-1">
      {/* Wrapper exists to hang the edge fades over the scroll box; the scroll box
          itself can't host them, since they would scroll away with the tabs. */}
      <div className="app-region-no-drag relative flex min-w-0 items-center">
        <div
          ref={stripRef}
          role="tablist"
          aria-label="Open reviews"
          onKeyDown={onKeyDown}
          // Move/up are delegated here rather than bound per tab: pointer capture
          // keeps delivering to the pressed tab, but the strip is what survives a
          // reorder unmounting and remounting that tab mid-drag.
          onPointerMove={onTabPointerMove}
          onPointerUp={onTabPointerUp}
          onPointerCancel={onTabPointerUp}
          // gap-3 leaves room for the hairline separators drawn into it. Tabs
          // compress to their floor first; only then does the strip scroll —
          // without a bar, since a scrollbar in 40px of chrome is all noise.
          className="no-scrollbar flex min-w-0 items-center gap-3 overflow-x-auto"
        >
          {tabs.map((stop, index) => {
            const slice = stop.kind === "session" ? sessions[stop.id] : undefined;
            // A stop whose session is mid-close: skip the row rather than paint a nameless
            // tab for one frame.
            if (stop.kind === "session" && slice === undefined) {
              return null;
            }
            const name = slice === undefined ? "Start" : (names.get(slice.id) ?? slice.repo.name);
            return (
              <TabShell
                key={`${stop.kind}-${stop.id}`}
                domId={tabDomId(stop)}
                name={name}
                hint={
                  slice === undefined
                    ? "Ask for a review, or reopen one"
                    : tabHint(tabSubject(slice))
                }
                active={current !== null && sameTabStop(stop, current)}
                focusStop={index === focusIndex}
                closeLabel={`Close ${name}`}
                dragOffset={drag !== null && sameTabStop(drag.stop, stop) ? drag.offset : null}
                dragging={drag !== null}
                revealed={slice !== undefined && slice.id === revealedId}
                narrow={
                  narrow.has(tabDomId(stop)) && !(current !== null && sameTabStop(stop, current))
                }
                onActivate={() => activate(stop)}
                onClose={() => closeFromPointer(stop)}
                onPointerDown={(event) => onTabPointerDown(event, stop)}
              />
            );
          })}
        </div>
        {/* Tabs pass under the chrome colour rather than stopping at a hard edge,
            so a scrolled strip reads as continuing past the frame. */}
        {clipped.start && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-linear-to-r from-sidebar to-transparent"
          />
        )}
        {clipped.end && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-linear-to-l from-sidebar to-transparent"
          />
        )}
      </div>
      {/* One button, one meaning: a new tab, showing the start screen. It used to be a menu
          offering "Open Repository…" and "Open Review…", which made the strip's only
          affordance a pair of file pickers — the two errands a reader is *least* likely to
          be on. Both are still in the File menu; the start screen lists the reviews themselves
          rather than offering their picker, and says where the repository one is in one faint
          line at its foot (see StartScreen). */}
      <TooltipHint side="bottom" align="start" content={<ShortcutHint id="tab.new" />}>
        <Button
          variant="chrome"
          size="icon"
          aria-label="New tab"
          className="app-region-no-drag shrink-0"
          onClick={openStartTab}
        >
          <PlusIcon />
        </Button>
      </TooltipHint>
      {/* Draggable filler: the window must keep dragging right of the tab strip. ml-2 on gap-1
          keeps the title bar's 12px gap before it; its minimum is where crowding starts. */}
      <div ref={fillerRef} className="ml-2 min-w-6 flex-1" />
    </div>
  );
}
