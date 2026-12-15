export type CannotStart = "folder" | "notExecutable" | "interpreterMissing" | "interpreterUnusable";

export type ExecAnswer =
  | { kind: "starts" }
  | { kind: "absent" }
  | { kind: "cannotStart"; why: CannotStart };

export type PassedOver = { path: string; why: CannotStart };

export type Lookup =
  | { kind: "found"; path: string }
  | { kind: "notFound"; passedOver: PassedOver | null };

export function searchesPath(name: string): boolean {
  return !name.includes("/");
}

const MAXPATHLEN = 1024;

export async function lookUp(
  name: string,
  path: string,
  answer: (candidate: string) => Promise<ExecAnswer>,
): Promise<Lookup> {
  if (!searchesPath(name)) {
    return asIs(name, await answer(name));
  }
  if (name === "") {
    return { kind: "notFound", passedOver: null };
  }
  let passedOver: PassedOver | null = null;
  for (const entry of path.split(":")) {
    const folder = entry === "" ? "." : entry;
    if (byteLength(folder) + byteLength(name) + 2 > MAXPATHLEN) {
      continue;
    }
    const candidate = `${folder}/${name}`;
    const found = await answer(candidate);
    if (found.kind === "starts") {
      return { kind: "found", path: candidate };
    }
    if (found.kind === "cannotStart") {
      passedOver ??= { path: candidate, why: found.why };
    }
  }
  return { kind: "notFound", passedOver };
}

function asIs(path: string, answer: ExecAnswer): Lookup {
  switch (answer.kind) {
    case "starts":
      return { kind: "found", path };
    case "absent":
      return { kind: "notFound", passedOver: null };
    case "cannotStart":
      return { kind: "notFound", passedOver: { path, why: answer.why } };
  }
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}
