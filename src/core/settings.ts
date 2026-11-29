// Settings, styles and plugins. They travel one way only: from the main device to
// the others. Plugins are code, so a paired device must never send them back.
// Paths here are relative to the settings folder (usually ".obsidian").
import { hashOf } from "./content.ts";
import { readExpected, safeRemove, safeWrite } from "./files.ts";
import { findSkipped, linkMatcher } from "./paths.ts";
import type { BaseStore, Replica } from "./types.ts";

/** Never copied: this plugin's own state, and sync tools whose IDs do not say so. */
const PRIVATE_PLUGINS = ["seenc", "remotely-save", "obsidian-git"];
const ASSET_FOLDERS = ["themes", "snippets", "icons"];

function cleanParts(path: string): string[] | null {
  if (!path || path.length > 1024 || /[\\:\u0000]/.test(path)) return null;
  const parts = path.split("/");
  // Names ending in a dot or space mean something else on Windows.
  const bad = (p: string) => !p || p.startsWith(".") || /[. ]$/.test(p) || p === "node_modules";
  return parts.some(bad) ? null : parts;
}

/** Other sync tools usually hold sign-ins, so any plugin with "sync" in its ID stays. */
const isPrivatePlugin = (id: string) =>
  PRIVATE_PLUGINS.includes(id.toLowerCase()) || /sync/i.test(id);

/** True for a settings file that is copied to other devices. */
export function isSettingPath(path: string): boolean {
  const parts = cleanParts(path);
  if (!parts) return false;
  const name = parts[parts.length - 1];
  if (/sync-conflict| \(conflict /.test(name)) return false;
  if (parts.length === 1) {
    // Open tabs and layout belong to one device.
    return name.endsWith(".json") && !name.startsWith("workspace") && name !== "sync.json";
  }
  if (ASSET_FOLDERS.includes(parts[0])) return true;
  return parts[0] === "plugins" && parts.length >= 3 && !isPrivatePlugin(parts[1]);
}

/** True for a folder that may hold such files. */
export function isSettingFolder(path: string): boolean {
  const parts = cleanParts(path);
  if (!parts) return false;
  if (ASSET_FOLDERS.includes(parts[0])) return true;
  return parts[0] === "plugins" && (parts.length === 1 || !isPrivatePlugin(parts[1]));
}

/** The main's list of enabled plugins must never switch Seenc off on a device. */
export function keepSeencEnabled(path: string, data: Uint8Array): Uint8Array {
  if (path !== "community-plugins.json") return data;
  try {
    const enabled: unknown = JSON.parse(new TextDecoder().decode(data));
    if (!Array.isArray(enabled) || enabled.includes("seenc")) return data;
    return new TextEncoder().encode(JSON.stringify([...enabled, "seenc"], null, 2));
  } catch {
    return data;
  }
}

export interface MirrorOptions {
  /** The main device's settings. Only ever read. */
  source: Pick<Replica, "list" | "read" | "links">;
  /** This device's settings. */
  target: Replica;
  /** For each file, the main's version that was last applied here. */
  base: BaseStore;
}

export interface MirrorReport {
  updated: string[];
  removed: string[];
  retry: { path: string; reason: string }[];
}

/**
 * Brings this device's settings up to date with the main's. A change made here
 * stays until the main changes the same file. Anything replaced is backed up.
 */
export async function mirrorSettings({ source, target, base }: MirrorOptions): Promise<MirrorReport> {
  const report: MirrorReport = { updated: [], removed: [], retry: [] };
  const entries = await base.load();
  const main = await source.list();
  const local = await target.list();
  // A main with no settings at all is a fault, not a request to remove ours.
  if (!main.size) return report;

  const isLinked = linkMatcher([
    ...((await source.links?.()) ?? []),
    ...((await target.links?.()) ?? []),
  ]);
  const skipped = findSkipped([...main.keys(), ...local.keys()]);
  const leftAlone = (path: string) => !isSettingPath(path) || isLinked(path) || skipped.has(path);

  const attempt = async (path: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (e) {
      report.retry.push({ path, reason: e instanceof Error ? e.message : String(e) });
    }
  };

  for (const [path, wanted] of main) {
    if (leftAlone(path)) continue;
    const have = local.get(path);
    const applied = entries.get(path)?.hash;
    if (applied === wanted) continue; // nothing new from the main
    await attempt(path, async () => {
      if (have !== wanted) {
        const data = keepSeencEnabled(path, await readExpected(source as Replica, path, wanted));
        if ((await hashOf(data)) !== have) {
          await safeWrite(target, path, data, have ?? null);
          report.updated.push(path);
        }
      }
      await base.set(path, { hash: wanted });
    });
  }

  // Gone from the main: remove only what came from it and was not changed here.
  for (const [path, { hash }] of entries) {
    if (main.has(path) || leftAlone(path)) continue;
    await attempt(path, async () => {
      if (local.get(path) === hash) {
        await safeRemove(target, path, hash);
        report.removed.push(path);
      }
      await base.delete(path);
    });
  }
  return report;
}
