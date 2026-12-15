import { pullRequestLabel, type PullRequest } from "../../../shared/pull-request";
import { pullRequestNumber } from "./pull-request-names";
import { shortRef } from "./refs";

export type TabSubject = {
  repoName: string;
  repoPath: string;
  title: string | null;
  base: string | null;
  head: string | null;
  pr: PullRequest | null;
};

function parentDirName(path: string): string {
  const segments = path.split("/").filter((segment) => segment.length > 0);
  return segments.at(-2) ?? "";
}

export function tabName(subject: TabSubject): string {
  const name = contentName(subject);
  return subject.pr === null ? name : `${pullRequestNumber(subject.pr)} ${name}`;
}

function contentName(subject: TabSubject): string {
  const title = subject.title?.trim() ?? "";
  if (title !== "") {
    return title;
  }
  if (subject.head !== null && subject.head.trim() !== "") {
    return shortRef(subject.head);
  }
  return subject.repoName;
}

export function tabHint(subject: TabSubject): string {
  if (subject.base === null || subject.head === null) {
    return subject.repoPath;
  }
  const against = subject.pr === null ? subject.repoName : pullRequestLabel(subject.pr);
  return `${against}, ${shortRef(subject.base)} → ${shortRef(subject.head)}`;
}

function qualifiers(subject: TabSubject, name: string): string[] {
  const candidates = [
    subject.repoName,
    subject.head === null ? "" : shortRef(subject.head),
    parentDirName(subject.repoPath),
  ];
  return candidates.filter((candidate) => candidate !== "" && candidate !== name);
}

export function tabNames(subjects: readonly TabSubject[]): string[] {
  const names = subjects.map((subject) => tabName(subject));
  const shared = new Map<string, number[]>();
  for (const [index, name] of names.entries()) {
    shared.set(name, [...(shared.get(name) ?? []), index]);
  }
  const resolved = [...names];
  for (const [name, indexes] of shared) {
    if (indexes.length < 2) {
      continue;
    }
    const options = indexes.map((index) => {
      const subject = subjects[index];
      return subject === undefined ? [] : qualifiers(subject, name);
    });
    const depth = Math.max(...options.map((option) => option.length));
    for (let level = 0; level < depth; level += 1) {
      const picked = options.map((option) => option[level] ?? null);
      const distinct = new Set(picked.filter((value) => value !== null));
      if (distinct.size !== picked.length) {
        continue;
      }
      for (const [position, index] of indexes.entries()) {
        const qualifier = picked[position];
        if (qualifier !== undefined && qualifier !== null) {
          resolved[index] = `${name} (${qualifier})`;
        }
      }
      break;
    }
  }
  return resolved;
}
