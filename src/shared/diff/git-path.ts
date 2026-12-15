// git C-quotes a path holding special bytes (core.quotePath); this undoes it.
const SIMPLE_ESCAPES: Readonly<Record<string, number>> = {
  a: 0x07,
  b: 0x08,
  t: 0x09,
  n: 0x0a,
  v: 0x0b,
  f: 0x0c,
  r: 0x0d,
  '"': 0x22,
  "\\": 0x5c,
};

const UTF8 = new TextEncoder();

export function unquoteGitPath(name: string): string {
  if (!name.includes("\\")) {
    return name;
  }
  const quoted = name.length >= 2 && name.startsWith('"') && name.endsWith('"');
  const body = quoted ? name.slice(1, -1) : name;
  const bytes: number[] = [];
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index] ?? "";
    if (char !== "\\") {
      const point = body.codePointAt(index) ?? 0;
      const text = String.fromCodePoint(point);
      bytes.push(...UTF8.encode(text));
      index += text.length - 1;
      continue;
    }
    const next = body[index + 1] ?? "";
    const octal = /^[0-3][0-7]{2}$/u.exec(body.slice(index + 1, index + 4));
    if (octal !== null) {
      bytes.push(Number.parseInt(octal[0], 8));
      index += 3;
    } else if (next in SIMPLE_ESCAPES) {
      bytes.push(SIMPLE_ESCAPES[next] ?? 0);
      index += 1;
    } else {
      bytes.push(0x5c);
    }
  }
  return new TextDecoder("utf-8").decode(new Uint8Array(bytes));
}
