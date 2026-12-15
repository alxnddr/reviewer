const ELIDED = "…";

export function shortPath(path: string, max: number): string {
  if (path.length <= max) {
    return path;
  }
  const parts = path.split("/");
  const absolute = parts[0] === "";
  const folders = absolute ? parts.slice(1) : parts;
  const first = folders[0] ?? "";
  const head = first === ELIDED ? ELIDED : `${absolute ? "/" : ""}${first}/${ELIDED}`;
  let tail = "";
  for (const folder of folders.slice(1).toReversed()) {
    const longer = tail === "" ? folder : `${folder}/${tail}`;
    if (`${head}/${longer}`.length > max) {
      break;
    }
    tail = longer;
  }
  if (tail !== "") {
    return `${head}/${tail}`;
  }
  return `${ELIDED}${path.slice(path.length - (max - ELIDED.length))}`;
}
