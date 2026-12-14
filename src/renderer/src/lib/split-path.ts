/** A path split where a narrow label cuts it: the name is what the reader scans for, the
 * directory only disambiguates two files sharing one name, so a label that runs out of room
 * spends the directory first. The rail's file heading (`components/CommentsPanel.tsx`) and
 * `components/ElidedPath.tsx` (a code figure's caption, a moved block's chip) cut a path this way. */
export function splitPath(path: string): { dir: string; name: string } {
  const cut = path.lastIndexOf("/");
  return cut === -1
    ? { dir: "", name: path }
    : { dir: path.slice(0, cut), name: path.slice(cut + 1) };
}
