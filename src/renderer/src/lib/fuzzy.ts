export function fuzzyMatches(query: string, text: string): boolean {
  const needle = query.replaceAll(/\s/gu, "").toLowerCase();
  if (needle.length === 0) {
    return true;
  }
  const haystack = text.toLowerCase();
  let searchFrom = 0;
  for (const char of needle) {
    const foundAt = haystack.indexOf(char, searchFrom);
    if (foundAt === -1) {
      return false;
    }
    searchFrom = foundAt + 1;
  }
  return true;
}
