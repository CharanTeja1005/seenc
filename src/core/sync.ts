import { encode, hashOf, merge3, mergeableText } from "./content.ts";
import { readExpected, safeRemove, safeWrite } from "./files.ts";
import { conflictPath } from "./paths.ts";
import { plan } from "./plan.ts";
import type { Action, BaseEntry, BaseStore, Kept, Listing, Replica, Skipped } from "./types.ts";

export const MAX_UNCONFIRMED_DELETES = 10;

export interface SyncOptions {
  /** This device. */
  local: Replica;
  /** The main device. */
  remote: Replica;
  base: BaseStore;
  deviceName: string;
  /** Asked when one sync would delete many files. Without it they are held. */
  confirmDeletes?: (paths: string[]) => Promise<boolean>;
}

export interface SyncReport {
  copied: string[];
  deleted: string[];
  merged: string[];
  conflicts: { path: string; copy: string }[];
  skipped: Skipped[];
  /** Not deleted, because the file moved to a place that does not sync. */
  kept: Kept[];
  heldDeletes: string[];
  /** Left for the next sync, because of a change or an error. */
  retry: { path: string; reason: string }[];
}

interface Context extends SyncOptions {
  entries: Map<string, BaseEntry>;
  localFiles: Listing;
  remoteFiles: Listing;
  report: SyncReport;
}

/** Runs one two-way sync. The caller must run only one at a time per main. */
export async function sync(options: SyncOptions): Promise<SyncReport> {
  const entries = await options.base.load();
  const localFiles = await options.local.list();
  const remoteFiles = await options.remote.list();
  // Asked after list(), which is what finds them.
  const links = [
    ...((await options.local.links?.()) ?? []),
    ...((await options.remote.links?.()) ?? []),
  ];
  const { actions, skipped, kept } = plan(entries, localFiles, remoteFiles, links);

  const report: SyncReport = {
    copied: [],
    deleted: [],
    merged: [],
    conflicts: [],
    skipped,
    kept: kept.map(({ path, movedTo }) => ({ path, movedTo })),
    heldDeletes: [],
    retry: [],
  };
  const ctx: Context = { ...options, entries, localFiles, remoteFiles, report };

  for (const { path, movedTo, movedHash } of kept) {
    const entry = entries.get(path)!;
    if (entry.moved?.to !== movedTo || entry.moved.hash !== movedHash) {
      await options.base.set(path, { ...entry, moved: { to: movedTo, hash: movedHash } });
    }
  }

  const deletes = actions.filter((a) => a.type === "delete").map((a) => a.path);
  const holdDeletes =
    deletes.length > MAX_UNCONFIRMED_DELETES && !(await options.confirmDeletes?.(deletes));
  if (holdDeletes) report.heldDeletes = deletes;

  for (const action of actions) {
    if (holdDeletes && action.type === "delete") continue;
    try {
      await apply(ctx, action);
    } catch (e) {
      report.retry.push({ path: action.path, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return report;
}

async function apply(ctx: Context, action: Action): Promise<void> {
  const { local, remote, base, report } = ctx;
  const { path } = action;

  switch (action.type) {
    case "forget":
      await keepPrevious(ctx, path);
      return base.delete(path);

    case "same": {
      const known = ctx.entries.get(path);
      // Back on both sides: write a fresh record, which forgets any move.
      if (known?.hash === action.hash && !known.moved) return;
      return record(ctx, path, await readExpected(local, path, action.hash));
    }

    case "copy": {
      const [source, target] = action.from === "local" ? [local, remote] : [remote, local];
      const data = await readExpected(source, path, action.hash);
      await safeWrite(target, path, data, action.expected);
      await record(ctx, path, data);
      report.copied.push(path);
      return;
    }

    case "delete": {
      await safeRemove(action.on === "local" ? local : remote, path, action.expected);
      await keepPrevious(ctx, path);
      await base.delete(path);
      report.deleted.push(path);
      return;
    }

    case "merge":
    case "conflict": {
      const mine = await readExpected(local, path, action.local);
      const theirs = await readExpected(remote, path, action.remote);
      const merged = action.type === "merge" ? tryMerge(ctx, path, mine, theirs) : null;
      if (merged === null) return keepBoth(ctx, path, mine, theirs, action.local, action.remote);

      // Main first. If we stop here, the next sync merges again to the same result.
      await safeWrite(remote, path, merged, action.remote);
      await safeWrite(local, path, merged, action.local);
      await record(ctx, path, merged);
      report.merged.push(path);
    }
  }
}

function tryMerge(
  ctx: Context,
  path: string,
  mine: Uint8Array,
  theirs: Uint8Array,
): Uint8Array | null {
  const ancestor = ctx.entries.get(path)?.text;
  const localText = mergeableText(path, mine);
  const remoteText = mergeableText(path, theirs);
  if (ancestor === undefined || localText === undefined || remoteText === undefined) return null;
  const merged = merge3(ancestor, localText, remoteText);
  return merged === null ? null : encode(merged);
}

/**
 * The note takes the main's version; this device's version becomes a conflict
 * copy on both sides. The copy is written before anything is overwritten.
 */
async function keepBoth(
  ctx: Context,
  path: string,
  mine: Uint8Array,
  theirs: Uint8Array,
  localHash: string,
  remoteHash: string,
): Promise<void> {
  const { local, remote, localFiles, remoteFiles } = ctx;

  // Reuse a name only if it is free, or already holds exactly this content
  // (left over from an interrupted sync).
  const usable = (files: Listing, name: string) =>
    !files.has(name) || files.get(name) === localHash;
  let attempt = 1;
  let copy = conflictPath(path, ctx.deviceName, localHash);
  while (!usable(localFiles, copy) || !usable(remoteFiles, copy)) {
    copy = conflictPath(path, ctx.deviceName, localHash, ++attempt);
  }

  for (const [replica, files] of [[local, localFiles], [remote, remoteFiles]] as const) {
    if (!files.has(copy)) await safeWrite(replica, copy, mine, null);
  }
  await record(ctx, copy, mine);

  await safeWrite(local, path, theirs, localHash);
  await record(ctx, path, theirs, remoteHash);
  ctx.report.conflicts.push({ path, copy });
}

async function record(
  ctx: Context,
  path: string,
  data: Uint8Array,
  hash?: string,
): Promise<void> {
  const text = mergeableText(path, data);
  const entry: BaseEntry = { hash: hash ?? (await hashOf(data)) };
  if (text !== undefined) entry.text = text;
  await keepPrevious(ctx, path, text);
  await ctx.base.set(path, entry);
}

/**
 * Backs up, on this device, the last synced text of a note that is being
 * replaced or deleted. This covers edits made here as well as on the main.
 */
async function keepPrevious(ctx: Context, path: string, next?: string): Promise<void> {
  const previous = ctx.entries.get(path)?.text;
  if (previous !== undefined && previous !== next) {
    await ctx.local.backup(path, encode(previous));
  }
}
