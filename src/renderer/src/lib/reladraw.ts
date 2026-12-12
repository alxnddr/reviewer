// How a drawn ```` ```reladraw ```` SVG becomes an image in the window, with no reladraw and no
// DOM in it. `components/document/ReladrawDiagram.tsx` is the effectful half (the lazy load, the
// palette read, the `<img>`); `shared/reladraw.ts` is the draw itself and the reader's palette as
// a reladraw theme (`reladrawTheme`, shared with `rvw`'s previews so a preview is the picture the
// reader sees); `lib/diagram-view.ts` is how big the image stands and how the viewer zooms it.

/** An SVG as an image URL. Base64 over its UTF-8 bytes, because a label may hold any character
 * and `btoa` takes only Latin-1. An image rather than inserted markup is the security posture
 * (`shared/reladraw.ts`'s header): drawn through `<img>`, an SVG runs no script, loads nothing
 * and follows no link, and the window's CSP already admits `img-src data:`. */
export function svgDataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x80_00) {
    binary += String.fromCodePoint(...bytes.subarray(start, start + 0x80_00));
  }
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}
