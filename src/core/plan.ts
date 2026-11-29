import { findSkipped, isIgnored, linkMatcher } from "./paths.ts";
import type { Action, BaseEntry, Kept, Listing, Skipped } from "./types.ts";

export interface Plan {
  actions: Action[];
  skipped: Skipped[];
  kept: (Kept & { movedHash: string })[];
}

export class EmptySideError extends Error {
  constructor(side: string) {
    super(`The ${side} side lists no files but has synced before. Nothing was changed.`);
    this.name = "EmptySideError";
  }
}

const visible = <T>(map: Map<string, T>) =>
  new Map([...map].filter(([path]) => !isIgnored(path)));

/** SHA-256 of nothing. Empty files all match, so they say nothing about moves. */
const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/**
 * Where a missing file went, if it was moved to a place that does not sync.
 * `candidates` are the skipped files that have never synced, on the side where
 * the file went missing.
 */
function movedTarget(candidates: Listing, entry: BaseEntry): [string, string] | undefined {
  // Already known to have moved: still there under that name, however edited.
  const known = entry.moved;
  const now = known && candidates.get(known.to);
  if (known && now !== undefined) return [known.to, now];
  // Otherwise look for the same content: as last synced, or as last seen there.
  for (const wanted of [entry.hash, known?.hash]) {
    if (wanted === undefined || wanted === EMPTY) continue;
    for (const found of candidates) if (found[1] === wanted) return found;
  }
  return undefined;
}

/** Decides what to do with every file. Pure: reads and writes nothing. */
export function plan(
  baseAll: Map<string, BaseEntry>,
  localAll: Listing,
  remoteAll: Listing,
  links: string[] = [],
): Plan {
  const base = visible(baseAll);
  const local = visible(localAll);
  const remote = visible(remoteAll);

  if (base.size > 0 && local.size === 0) throw new EmptySideError("local");
  if (base.size > 0 && remote.size === 0) throw new EmptySideError("main");

  const skippedMap = findSkipped([...local.keys(), ...remote.keys()]);
  const linked = [...new Set(links)].filter((path) => !isIgnored(path));
  const isLinked = linkMatcher(linked);
  const isSkipped = (path: string) => skippedMap.has(path) || isLinked(path);
  const neverSynced = (files: Listing): Listing =>
    new Map([...files].filter(([path]) => !base.has(path) && isSkipped(path)));
  const movedHere = neverSynced(local);
  const movedOnMain = neverSynced(remote);
  const actions: Action[] = [];
  const kept: Plan["kept"] = [];

  for (const path of new Set([...base.keys(), ...local.keys(), ...remote.keys()])) {
    // Skipped is not deleted: nothing happens to it, on either side or in the base.
    if (isSkipped(path)) continue;
    const action = decide(path, base.get(path)?.hash, local.get(path), remote.get(path));
    if (action?.type === "delete") {
      // The side that no longer has it is the one that may have moved it.
      const candidates = action.on === "remote" ? movedHere : movedOnMain;
      const target = movedTarget(candidates, base.get(path)!);
      if (target) {
        kept.push({ path, movedTo: target[0], movedHash: target[1] });
        continue;
      }
    }
    if (action) actions.push(action);
  }

  // Deletes go first so they can free up names for new files.
  actions.sort((a, b) => Number(b.type === "delete") - Number(a.type === "delete"));
  const skipped: Skipped[] = [
    ...linked.map((path) => ({ path, reason: "linked" as const })),
    ...[...skippedMap]
      .filter(([path]) => !isLinked(path))
      .map(([path, reason]) => ({ path, reason })),
  ];
  return { actions, skipped, kept };
}

function decide(path: string, base?: string, local?: string, remote?: string): Action | null {
  if (local === remote) {
    return local === undefined ? { type: "forget", path } : { type: "same", path, hash: local };
  }

  // Only one side has it.
  if (local === undefined) {
    // Unchanged since the last sync: it was deleted here. Otherwise new or edited.
    return remote === base
      ? { type: "delete", path, on: "remote", expected: remote! }
      : { type: "copy", path, from: "remote", hash: remote!, expected: null };
  }
  if (remote === undefined) {
    return local === base
      ? { type: "delete", path, on: "local", expected: local }
      : { type: "copy", path, from: "local", hash: local, expected: null };
  }

  // Both have it, with different contents.
  if (local === base) return { type: "copy", path, from: "remote", hash: remote, expected: local };
  if (remote === base) return { type: "copy", path, from: "local", hash: local, expected: remote };
  return base === undefined
    ? { type: "conflict", path, local, remote }
    : { type: "merge", path, local, remote };
}
