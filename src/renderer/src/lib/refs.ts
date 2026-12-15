const HEX_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

export function shortRef(ref: string): string {
  return HEX_SHA.test(ref) ? shortSha(ref) : ref;
}
