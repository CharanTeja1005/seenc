import { diff3Merge } from "node-diff3";

/** SHA-256 hex, using the Web Crypto API (available on desktop and mobile). */
export async function hashOf(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

/**
 * The note's text, or undefined if it must never be line-merged: not Markdown,
 * not valid UTF-8, or an Excalidraw drawing.
 */
export function mergeableText(path: string, data: Uint8Array): string | undefined {
  const lower = path.toLowerCase();
  if (!lower.endsWith(".md") || lower.endsWith(".excalidraw.md")) return undefined;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    return undefined;
  }
  return /^excalidraw-plugin:/m.test(text) ? undefined : text;
}

/** Line-based 3-way merge. Returns null when both sides changed the same place. */
export function merge3(base: string, local: string, remote: string): string | null {
  const regions = diff3Merge(local.split("\n"), base.split("\n"), remote.split("\n"), {
    excludeFalseConflicts: true,
  });
  const lines: string[] = [];
  for (const region of regions) {
    if (!region.ok) return null;
    for (const line of region.ok) lines.push(line);
  }
  return lines.join("\n");
}
