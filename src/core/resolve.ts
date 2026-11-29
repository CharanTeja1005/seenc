import { hashOf } from "./content.ts";
import { readExpected, safeRemove, safeWrite } from "./files.ts";
import { isConflictPath, keptPath } from "./paths.ts";
import type { Replica } from "./types.ts";

/** "note" keeps the note as it is; "copy" puts the conflict copy's text in it. */
export type Choice = "note" | "copy" | "both";

/**
 * Applies the user's choice on one device, as ordinary file changes. The next
 * sync carries them to the other side like any other edit.
 */
export async function resolveConflict(
  replica: Replica,
  note: string,
  copy: string,
  choice: Choice,
): Promise<void> {
  if (!isConflictPath(copy)) throw new Error(`${copy} is not a conflict copy`);
  const files = await replica.list();
  const copyHash = files.get(copy);
  if (copyHash === undefined) throw new Error(`${copy} no longer exists`);
  const data = await readExpected(replica, copy, copyHash);

  if (choice === "copy" && (await hashOf(data)) !== files.get(note)) {
    await safeWrite(replica, note, data, files.get(note) ?? null);
  }
  if (choice === "both") {
    const kept = keptPath(copy);
    await safeWrite(replica, kept, data, null);
  }
  await safeRemove(replica, copy, copyHash);
}

/** Brings back an old version, after backing up whatever is there now. */
export async function restoreVersion(
  replica: Replica,
  path: string,
  data: Uint8Array,
): Promise<void> {
  const current = (await replica.list()).get(path) ?? null;
  if (current !== (await hashOf(data))) await safeWrite(replica, path, data, current);
}
