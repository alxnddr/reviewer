import { describe, expect, it } from "vitest";
import * as reladraw from "reladraw";
import { drawReladraw } from "../../../shared/reladraw";
import {
  actualSizeView,
  CLICK_SLOP,
  constrain,
  doubleClickOpens,
  escapeIntent,
  fitScale,
  fitView,
  holdView,
  INLINE_FRAME,
  inlineBox,
  inlineScale,
  inlineSize,
  KEEP_VISIBLE,
  MAX_FIT_SCALE,
  MAX_SCALE,
  panBy,
  pastFit,
  pressTravel,
  scaleLimits,
  settleView,
  svgSize,
  VIEWER_PADDING,
  wheelIntent,
  wheelPanDelta,
  wheelZoomFactor,
  wheelZooms,
  zoomAt,
  zoomLabel,
  type Size,
  type View,
} from "./diagram-view";

// The geometry of a diagram in the column and in the full-window view. The column half is tested against
// the CSS it hands to layout (`inlineBox`), read back here the way layout reads it, so the claim
// that the box is its final height at mount is arithmetic rather than hope.

describe("svgSize", () => {
  it("reads the pixel size reladraw writes on the root", () => {
    const drawing = drawReladraw(reladraw, 'node a "A"');
    const size = svgSize(drawing.ok ? drawing.svg : "");
    expect(size?.width).toBeGreaterThan(0);
    expect(size?.height).toBeGreaterThan(0);
    expect(svgSize('<svg width="117" height="127.5px" viewBox="0 0 1 1">')).toEqual({
      width: 117,
      height: 127.5,
    });
  });

  it("falls back to the viewBox, which is where mermaid states its size", () => {
    // Mermaid's root, as it writes it: a percentage width, a max-width style, and the viewBox.
    const mermaid =
      '<svg id="mermaid-diagram-3" width="100%" xmlns="http://www.w3.org/2000/svg" style="max-width: 523.5px;" viewBox="-8 -8 523.5 300" role="graphics-document document">';
    expect(svgSize(mermaid)).toEqual({ width: 523.5, height: 300 });
    expect(svgSize('<svg viewBox="0,0,10,20">')).toEqual({ width: 10, height: 20 });
  });

  it("answers null when the root carries no usable size", () => {
    expect(svgSize('<svg width="100%" height="10">')).toBeNull();
    expect(svgSize('<svg viewBox="0 0 0 10">')).toBeNull();
    expect(svgSize('<svg viewBox="0 0 10">')).toBeNull();
    expect(svgSize('<svg viewBox="a b c d">')).toBeNull();
    expect(svgSize('<g width="10" height="10">')).toBeNull();
  });
});

/** The size layout gives `inlineBox`'s style with `room` px to stand in (the column, unless a
 * host sets `--diagram-room`): `min(room, Npx)`, and the height from the aspect ratio. */
function laidOut(box: { width: string; aspectRatio: string }, room: number): Size {
  const cap = /^min\(var\(--diagram-room, 100%\), (?<px>[\d.e+-]+)px\)$/u.exec(box.width)?.groups?.[
    "px"
  ];
  const ratio = /^(?<w>[\d.]+) \/ (?<h>[\d.]+)$/u.exec(box.aspectRatio)?.groups;
  if (cap === undefined || ratio === undefined) {
    throw new Error(`unexpected box ${JSON.stringify(box)}`);
  }
  const width = Math.min(room, Number(cap));
  return { width, height: (width * Number(ratio["h"])) / Number(ratio["w"]) };
}

describe("a diagram given more room than its column", () => {
  it("is centred on the column by equal margins, negative when it is wider", () => {
    const box = inlineBox({ width: 1800, height: 400 }, 520);
    expect(box.marginInline).toBe(`calc((100% - ${box.width}) / 2)`);
    // In a 720 px column with a 1200 px room: 1200 wide, so 240 px out on either side.
    const size = laidOut(box, 1200);
    expect(size.width).toBe(1200);
    expect((720 - size.width) / 2).toBe(-240);
  });
});

describe("a diagram in the column", () => {
  const MAX = 520;

  it("never scales up past its natural size", () => {
    expect(inlineScale({ width: 200, height: 100 }, 700, MAX)).toBe(1);
    expect(inlineSize({ width: 200, height: 100 }, 700, MAX)).toEqual({ width: 200, height: 100 });
  });

  it("scales down to the column, keeping its aspect ratio", () => {
    expect(inlineSize({ width: 1400, height: 400 }, 700, MAX)).toEqual({ width: 700, height: 200 });
  });

  it("scales down to fit under the height cap, narrowing with it", () => {
    expect(inlineSize({ width: 400, height: 1040 }, 700, MAX)).toEqual({ width: 200, height: 520 });
  });

  it("takes whichever of the column and the cap binds harder", () => {
    // Too wide and too tall: the column halves it, the cap quarters it.
    expect(inlineSize({ width: 1400, height: 2080 }, 700, MAX)).toEqual({
      width: 350,
      height: 520,
    });
  });

  it.each([
    [{ width: 200, height: 100 }, 700],
    [{ width: 1400, height: 400 }, 700],
    [{ width: 400, height: 1040 }, 700],
    [{ width: 1400, height: 2080 }, 700],
    [{ width: 523.5, height: 300 }, 320],
    [{ width: 900, height: 900 }, 1200],
    [{ width: 37, height: 4000 }, 640],
  ])("lays out %o in a %ipx column at exactly inlineSize", (natural, column) => {
    const box = inlineBox(natural, MAX);
    const laid = laidOut(box, column);
    const expected = inlineSize(natural, column, MAX);
    expect(laid.width).toBeCloseTo(expected.width, 6);
    expect(laid.height).toBeCloseTo(expected.height, 6);
  });
});

const CONTENT: Size = { width: 1000, height: 500 };
const PANE: Size = { width: 848, height: 648 };

describe("fit", () => {
  it("fits the whole diagram inside the padding, centred", () => {
    const view = fitView(CONTENT, PANE);
    expect(view.scale).toBeCloseTo((848 - 2 * VIEWER_PADDING) / 1000, 9);
    expect(view.x).toBeCloseTo(VIEWER_PADDING, 9);
    expect(view.y + CONTENT.height * view.scale).toBeCloseTo(PANE.height - view.y, 9);
  });

  it("scales a small diagram up, but not past MAX_FIT_SCALE", () => {
    expect(fitScale({ width: 40, height: 20 }, PANE)).toBe(MAX_FIT_SCALE);
  });

  it("stays positive in a pane smaller than its padding", () => {
    expect(fitScale(CONTENT, { width: 10, height: 10 })).toBeGreaterThan(0);
  });
});

describe("zoomAt", () => {
  const start: View = { scale: 1, x: 100, y: 50 };

  it("keeps the point under the cursor where it was", () => {
    const point = { x: 400, y: 300 };
    const before = { x: (point.x - start.x) / start.scale, y: (point.y - start.y) / start.scale };
    const view = zoomAt(start, 2, point, CONTENT, PANE);
    expect(view.scale).toBe(2);
    expect(view.x + before.x * view.scale).toBeCloseTo(point.x, 9);
    expect(view.y + before.y * view.scale).toBeCloseTo(point.y, 9);
  });

  it("holds the scale to the limits", () => {
    const limits = scaleLimits(CONTENT, PANE);
    expect(zoomAt(start, 1000, { x: 0, y: 0 }, CONTENT, PANE).scale).toBe(limits.max);
    expect(zoomAt(start, 0.0001, { x: 0, y: 0 }, CONTENT, PANE).scale).toBe(limits.min);
    expect(limits.max).toBe(MAX_SCALE);
  });

  it("lets a tiny diagram's fit exceed MAX_SCALE when it must", () => {
    const tiny = { width: 2, height: 1 };
    expect(scaleLimits(tiny, PANE).max).toBe(Math.max(MAX_SCALE, fitScale(tiny, PANE)));
  });

  it("goes to 100% about the pane's centre", () => {
    const fitted = fitView(CONTENT, PANE);
    const view = actualSizeView(fitted, CONTENT, PANE);
    expect(view.scale).toBe(1);
    const centre = { x: PANE.width / 2, y: PANE.height / 2 };
    const pointBefore = (centre.x - fitted.x) / fitted.scale;
    expect(view.x + pointBefore * view.scale).toBeCloseTo(centre.x, 9);
  });
});

describe("panning", () => {
  it("moves the diagram by the drag", () => {
    const view = panBy({ scale: 1, x: 0, y: 0 }, 30, -20, CONTENT, PANE);
    expect(view).toEqual({ scale: 1, x: 30, y: -20 });
  });

  it("never loses the diagram off an edge", () => {
    const far = panBy({ scale: 1, x: 0, y: 0 }, 1e6, 1e6, CONTENT, PANE);
    expect(far.x).toBe(PANE.width - KEEP_VISIBLE);
    expect(far.y).toBe(PANE.height - KEEP_VISIBLE);
    const back = panBy({ scale: 1, x: 0, y: 0 }, -1e6, -1e6, CONTENT, PANE);
    expect(back.x + CONTENT.width).toBe(KEEP_VISIBLE);
    expect(back.y + CONTENT.height).toBe(KEEP_VISIBLE);
  });

  it("keeps a diagram drawn smaller than KEEP_VISIBLE wholly on screen", () => {
    const small = { width: 20, height: 10 };
    const view = constrain({ scale: 1, x: -500, y: 5000 }, small, PANE);
    expect(view.x).toBe(0);
    expect(view.y).toBe(PANE.height - small.height);
  });
});

describe("wheelZoomFactor", () => {
  it("zooms in on a wheel up and out on a wheel down", () => {
    expect(wheelZoomFactor(-100, 0, false)).toBeGreaterThan(1);
    expect(wheelZoomFactor(100, 0, false)).toBeLessThan(1);
    expect(wheelZoomFactor(0, 0, false)).toBe(1);
  });

  it("makes one wheel notch about one button step", () => {
    expect(wheelZoomFactor(-100, 0, false)).toBeCloseTo(1.22, 2);
  });

  it("follows a pinch's small deltas more closely than a wheel's", () => {
    expect(wheelZoomFactor(-5, 0, true)).toBeGreaterThan(wheelZoomFactor(-5, 0, false));
  });

  it("reads lines and pages as pixels, and holds one event to [½, 2]", () => {
    expect(wheelZoomFactor(1, 1, false)).toBeCloseTo(wheelZoomFactor(16, 0, false), 9);
    expect(wheelZoomFactor(-10, 2, false)).toBe(2);
    expect(wheelZoomFactor(10_000, 0, true)).toBe(0.5);
  });
});

describe("wheelZooms", () => {
  it("zooms on a pinch (ctrlKey) or with ⌘ held, and pans on every other wheel", () => {
    expect(wheelZooms({ ctrlKey: true, metaKey: false })).toBe(true);
    expect(wheelZooms({ ctrlKey: false, metaKey: true })).toBe(true);
    expect(wheelZooms({ ctrlKey: false, metaKey: false })).toBe(false);
  });
});

describe("wheelPanDelta", () => {
  it("moves the drawing against the scroll on both axes", () => {
    expect(wheelPanDelta(30, -12, 0)).toEqual({ dx: -30, dy: 12 });
    expect(wheelPanDelta(0, 0, 0)).toEqual({ dx: 0, dy: 0 });
  });

  it("reads lines and pages as pixels, as the zoom does", () => {
    expect(wheelPanDelta(1, 2, 1)).toEqual({ dx: -16, dy: -32 });
    expect(wheelPanDelta(0, 1, 2)).toEqual({ dx: 0, dy: -400 });
  });

  it("leaves holding the diagram on screen to panBy", () => {
    const view = fitView(CONTENT, PANE);
    const { dx, dy } = wheelPanDelta(0, 1_000_000, 0);
    const moved = panBy(view, dx, dy, CONTENT, PANE);
    expect(moved.y + CONTENT.height * moved.scale).toBeGreaterThanOrEqual(KEEP_VISIBLE);
  });
});

describe("zoomLabel", () => {
  it("says the scale as a whole percentage", () => {
    expect(zoomLabel(1)).toBe("100%");
    expect(zoomLabel(0.4567)).toBe("46%");
  });
});

describe("zoomed in the column (INLINE_FRAME)", () => {
  // The inline box: a 1400×400 drawing in a 700px column stands 700×200.
  const NATURAL: Size = { width: 1400, height: 400 };
  const BOX: Size = inlineSize(NATURAL, 700, 520);

  it("fits by filling the box exactly, with no padding and never up", () => {
    const view = fitView(NATURAL, BOX, INLINE_FRAME);
    expect(view).toEqual({ scale: 0.5, x: 0, y: 0 });
    // A small drawing's box is its natural size, and its fit is 100%, not the viewer's 2×.
    const small = { width: 200, height: 100 };
    expect(fitScale(small, inlineSize(small, 700, 520), INLINE_FRAME)).toBe(1);
  });

  it("does not zoom out past the fit", () => {
    const fitted = fitView(NATURAL, BOX, INLINE_FRAME);
    expect(scaleLimits(NATURAL, BOX, INLINE_FRAME).min).toBe(fitted.scale);
    expect(zoomAt(fitted, 0.01, { x: 10, y: 10 }, NATURAL, BOX, INLINE_FRAME)).toEqual(fitted);
  });

  it("makes a drag at fit do nothing", () => {
    const fitted = fitView(NATURAL, BOX, INLINE_FRAME);
    expect(panBy(fitted, 120, -80, NATURAL, BOX, INLINE_FRAME)).toEqual(fitted);
    expect(pastFit(fitted, NATURAL, BOX, INLINE_FRAME)).toBe(false);
  });

  it("pans a zoomed drawing, but never opens a gap at the box's edge", () => {
    const zoomed = zoomAt(
      fitView(NATURAL, BOX, INLINE_FRAME),
      2,
      { x: 350, y: 100 },
      NATURAL,
      BOX,
      INLINE_FRAME,
    );
    expect(pastFit(zoomed, NATURAL, BOX, INLINE_FRAME)).toBe(true);
    const moved = panBy(zoomed, 30, 0, NATURAL, BOX, INLINE_FRAME);
    expect(moved.x).toBe(Math.min(zoomed.x + 30, 0));
    const left = panBy(zoomed, 1e6, 1e6, NATURAL, BOX, INLINE_FRAME);
    expect(left.x).toBe(0);
    expect(left.y).toBe(0);
    const right = panBy(zoomed, -1e6, -1e6, NATURAL, BOX, INLINE_FRAME);
    expect(right.x + NATURAL.width * right.scale).toBe(BOX.width);
    expect(right.y + NATURAL.height * right.scale).toBe(BOX.height);
  });

  it("centres the drawing on an axis it does not fill", () => {
    // A pane a pixel taller than the drawing at fit, as an integer measurement can leave it.
    const pane = { width: 700, height: 201 };
    const view = constrain({ scale: 0.5, x: 0, y: 40 }, NATURAL, pane, INLINE_FRAME);
    expect(view.y).toBeCloseTo(0.5, 9);
  });

  it("remembers a view zoomed back to the fit as the fit itself", () => {
    const fitted = fitView(NATURAL, BOX, INLINE_FRAME);
    const zoomed = zoomAt(fitted, 2, { x: 0, y: 0 }, NATURAL, BOX, INLINE_FRAME);
    expect(settleView(zoomed, NATURAL, BOX, INLINE_FRAME)).toBe(zoomed);
    const back = zoomAt(zoomed, 0.01, { x: 0, y: 0 }, NATURAL, BOX, INLINE_FRAME);
    expect(settleView(back, NATURAL, BOX, INLINE_FRAME)).toBe("fit");
    // The viewer may sit below its fit, and keeps whatever view the reader left it on.
    const small = zoomAt(fitView(CONTENT, PANE), 0.1, { x: 0, y: 0 }, CONTENT, PANE);
    expect(settleView(small, CONTENT, PANE)).toBe(small);
  });

  it("holds a chosen view to a pane that has grown past it", () => {
    const zoomed = { scale: 0.6, x: -50, y: -20 };
    const wider = inlineSize(NATURAL, 1400, 520);
    const held = holdView(zoomed, NATURAL, wider, INLINE_FRAME);
    expect(held.scale).toBe(fitScale(NATURAL, wider, INLINE_FRAME));
    expect(pastFit(held, NATURAL, wider, INLINE_FRAME)).toBe(false);
  });

  it("leaves the viewer's frame as it was — the default every caller without one gets", () => {
    const view = { scale: 1, x: 0, y: 0 };
    expect(panBy(view, 1e6, 0, CONTENT, PANE).x).toBe(PANE.width - KEEP_VISIBLE);
    expect(scaleLimits(CONTENT, PANE).min).toBeLessThan(fitScale(CONTENT, PANE));
  });
});

describe("wheelIntent", () => {
  const plain = { ctrlKey: false, metaKey: false };

  it("leaves a plain scroll over the column to the page", () => {
    expect(wheelIntent(plain, "inline")).toBe("pass");
  });

  it("pans on a plain scroll in the full view", () => {
    expect(wheelIntent(plain, "full")).toBe("pan");
  });

  it("zooms on a pinch or ⌘ in both", () => {
    for (const surface of ["inline", "full"] as const) {
      expect(wheelIntent({ ctrlKey: true, metaKey: false }, surface)).toBe("zoom");
      expect(wheelIntent({ ctrlKey: false, metaKey: true }, surface)).toBe("zoom");
    }
  });
});

describe("a double-click that opens the full view", () => {
  it("measures a press by the farthest it went, not where it ended", () => {
    const start = { x: 10, y: 10 };
    const out = pressTravel(0, start, { x: 40, y: 50 });
    expect(out).toBe(50);
    expect(pressTravel(out, start, { x: 10, y: 10 })).toBe(50);
  });

  it("opens when both presses were clicks", () => {
    expect(doubleClickOpens([0, CLICK_SLOP])).toBe(true);
    expect(doubleClickOpens([90, 1, 2])).toBe(true);
  });

  it("does not open when either press was a drag", () => {
    expect(doubleClickOpens([CLICK_SLOP + 1, 0])).toBe(false);
    expect(doubleClickOpens([0, 30])).toBe(false);
  });

  it("does not open on fewer than two presses", () => {
    expect(doubleClickOpens([])).toBe(false);
    expect(doubleClickOpens([0])).toBe(false);
  });
});

describe("escapeIntent", () => {
  it("leaves native full screen first, and goes back only from a window", () => {
    expect(escapeIntent(true)).toBe("leaveFullscreen");
    expect(escapeIntent(false)).toBe("back");
  });
});
