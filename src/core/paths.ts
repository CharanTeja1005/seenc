import type { Skipped } from "./types.ts";

const UNSUPPORTED = /[?:*"<>|\\\u0000-\u001f]/;
const CONFLICT_NAME = / \(conflict .+ [0-9a-f]{8}(-\d+)?\)(\.excalidraw\.md|\.[^./]+)?$/;
const MAX_STEM_BYTES = 180;

/** Hidden files and folders (.obsidian, .trash, .git, ...) never sync. */
export function isIgnored(path: string): boolean {
  return path.split("/").some((part) => part.startsWith("."));
}

/**
 * Paths that cannot be synced safely. They are left alone on both sides, and
 * must never be mistaken for deletions.
 */
export function findSkipped(paths: Iterable<string>): Map<string, Skipped["reason"]> {
  const all = [...new Set(paths)];
  const spellings = new Map<string, Set<string>>();
  const prefixes = (path: string) =>
    path.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"));

  for (const path of all) {
    for (const prefix of prefixes(path)) {
      const key = prefix.toLowerCase();
      spellings.set(key, (spellings.get(key) ?? new Set()).add(prefix));
    }
  }

  const skipped = new Map<string, Skipped["reason"]>();
  for (const path of all) {
    if (UNSUPPORTED.test(path)) skipped.set(path, "unsupported-name");
    else if (prefixes(path).some((p) => spellings.get(p.toLowerCase())!.size > 1)) {
      skipped.set(path, "case-collision");
    }
  }
  return skipped;
}

/** True for a linked path, or anything under one, however it is capitalised. */
export function linkMatcher(links: Iterable<string>): (path: string) => boolean {
  const key = (path: string) => path.normalize("NFC").toLowerCase();
  const keys = [...links].map(key);
  return (path) => keys.some((link) => key(path) === link || key(path).startsWith(`${link}/`));
}

function splitName(path: string): [stem: string, ext: string] {
  const slash = path.lastIndexOf("/");
  if (path.endsWith(".excalidraw.md")) {
    return [path.slice(0, -".excalidraw.md".length), ".excalidraw.md"];
  }
  const dot = path.lastIndexOf(".");
  return dot > slash + 1 ? [path.slice(0, dot), path.slice(dot)] : [path, ""];
}

function trimName(stem: string): string {
  const slash = stem.lastIndexOf("/") + 1;
  const encoder = new TextEncoder();
  const chars = [...stem.slice(slash)];
  while (encoder.encode(chars.join("")).length > MAX_STEM_BYTES) chars.pop();
  return stem.slice(0, slash) + chars.join("");
}

/** The same content from the same device always gets the same name. */
export function conflictPath(path: string, device: string, hash: string, attempt = 1): string {
  const [stem, ext] = splitName(path);
  const safeDevice = device.replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "device";
  const suffix = attempt > 1 ? `-${attempt}` : "";
  return `${trimName(stem)} (conflict ${safeDevice} ${hash.slice(0, 8)}${suffix})${ext}`;
}

export function isConflictPath(path: string): boolean {
  return CONFLICT_NAME.test(path);
}

/** The note a conflict copy belongs to. */
export function originalPath(copy: string): string {
  return copy.replace(/ \(conflict .+ [0-9a-f]{8}(-\d+)?\)/, "");
}

/** The new name for a conflict copy the user chose to keep. */
export function keptPath(path: string): string {
  return path.replace(/ \(conflict (.+ [0-9a-f]{8}(-\d+)?)\)/, " (kept $1)");
}
