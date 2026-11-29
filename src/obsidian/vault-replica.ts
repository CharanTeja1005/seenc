import type { DataAdapter } from "obsidian";
import { hashOf } from "../core/content.ts";
import { ChangedError } from "../core/files.ts";
import { isIgnored, linkMatcher } from "../core/paths.ts";
import type { Listing, Replica } from "../core/types.ts";
import type { Links } from "./links.ts";

export const BACKUP_DAYS = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

export const toBuffer = (data: Uint8Array): ArrayBuffer => data.slice().buffer as ArrayBuffer;

export async function ensureFolder(adapter: DataAdapter, path: string): Promise<void> {
  const parts = path.split("/").slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const folder = parts.slice(0, i).join("/");
    if (!(await adapter.exists(folder))) await adapter.mkdir(folder);
  }
}

function asText(data: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    return undefined;
  }
}

export interface Backup {
  /** Where the saved copy is. */
  file: string;
  /** The note it is a copy of. */
  path: string;
  time: number;
}

/** This device's notes, through Obsidian's file adapter. */
export class VaultReplica implements Replica {
  private hashes = new Map<string, { mtime: number; size: number; hash: string }>();
  /** Skips saving the same content twice in a row. */
  private lastBackup = new Map<string, string>();
  private adapter: DataAdapter;
  private backupDir: string;
  /** True while the user is typing in the note. */
  private isBusy: (path: string) => boolean;
  /** Missing on phones, where there is no file system to ask. */
  private finder?: Links;
  private found: string[] = [];

  constructor(
    adapter: DataAdapter,
    pluginDir: string,
    isBusy: (path: string) => boolean,
    finder?: Links,
  ) {
    this.finder = finder;
    this.adapter = adapter;
    this.backupDir = `${pluginDir}/backups`;
    this.isBusy = isBusy;
  }

  async list(): Promise<Listing> {
    const out: Listing = new Map();
    const hidden = (path: string) => path.slice(path.lastIndexOf("/") + 1).startsWith(".");
    const linked: string[] = [];
    const walk = async (folder: string) => {
      const links = ((await this.finder?.within(folder)) ?? []).filter((path) => !hidden(path));
      linked.push(...links);
      const isLinked = linkMatcher(links);
      const found = await this.adapter.list(folder);
      for (const path of found.files) {
        if (hidden(path) || isLinked(path)) continue;
        const stat = await this.adapter.stat(path);
        if (!stat) continue;
        let known = this.hashes.get(path);
        if (!known || known.mtime !== stat.mtime || known.size !== stat.size) {
          known = { mtime: stat.mtime, size: stat.size, hash: await hashOf(await this.read(path)) };
          this.hashes.set(path, known);
        }
        out.set(path, known.hash);
      }
      for (const child of found.folders) {
        if (!hidden(child) && !isLinked(child)) await walk(child);
      }
    };
    await walk("");
    this.found = linked;
    return out;
  }

  async links(): Promise<string[]> {
    return this.found;
  }

  /** Stops anything from reaching through a link, even one added mid-sync. */
  private async refuseLinked(path: string): Promise<void> {
    // Hidden paths never sync. They include this plugin's own backups.
    if (isIgnored(path)) return;
    const link = await this.finder?.through(path);
    if (link !== undefined) throw new Error(`${link} is a link, so Seenc leaves it alone`);
  }

  async read(path: string): Promise<Uint8Array> {
    await this.refuseLinked(path);
    return new Uint8Array(await this.adapter.readBinary(path));
  }

  private async check(path: string, expected: string | null): Promise<void> {
    if (this.isBusy(path)) throw new ChangedError(path);
    const exists = await this.adapter.exists(path);
    const actual = exists ? await hashOf(await this.read(path)) : null;
    if (actual !== expected) throw new ChangedError(path);
  }

  async write(path: string, data: Uint8Array, expected: string | null): Promise<void> {
    // First: even creating a parent folder would reach through a link.
    await this.refuseLinked(path);
    this.hashes.delete(path);
    const text = path.toLowerCase().endsWith(".md") ? asText(data) : undefined;
    if (expected !== null && text !== undefined) {
      // For notes, Obsidian can compare and replace in one step.
      const before = await this.adapter.read(path);
      await this.check(path, expected);
      let changed = false;
      await this.adapter.process(path, (current) => {
        changed = current !== before;
        return changed ? current : text;
      });
      if (changed) throw new ChangedError(path);
      // If saving as text altered any bytes, write the exact bytes.
      if ((await hashOf(await this.read(path))) !== (await hashOf(data))) {
        await this.adapter.writeBinary(path, toBuffer(data));
      }
      return;
    }
    await ensureFolder(this.adapter, path);
    await this.check(path, expected);
    await this.adapter.writeBinary(path, toBuffer(data));
  }

  async remove(path: string, expected: string): Promise<void> {
    await this.refuseLinked(path);
    await this.check(path, expected);
    await this.adapter.trashLocal(path);
    this.hashes.delete(path);
  }

  async backup(path: string, data: Uint8Array): Promise<void> {
    const hash = await hashOf(data);
    if (this.lastBackup.get(path) === hash) return;
    let time = Date.now();
    const day = new Date(time).toISOString().slice(0, 10);
    // Never overwrite an earlier backup saved in the same millisecond.
    let target = `${this.backupDir}/${day}/${time}/${path}`;
    while (await this.adapter.exists(target)) target = `${this.backupDir}/${day}/${++time}/${path}`;
    await ensureFolder(this.adapter, target);
    await this.adapter.writeBinary(target, toBuffer(data));
    this.lastBackup.set(path, hash);
  }

  /** All saved copies, newest first. */
  async listBackups(): Promise<Backup[]> {
    const out: Backup[] = [];
    if (!(await this.adapter.exists(this.backupDir))) return out;
    const walk = async (folder: string) => {
      const found = await this.adapter.list(folder);
      for (const file of found.files) {
        // <day>/<time>/<note path>
        const [, time, ...path] = file.slice(this.backupDir.length + 1).split("/");
        out.push({ file, path: path.join("/"), time: Number(time) });
      }
      for (const child of found.folders) await walk(child);
    };
    await walk(this.backupDir);
    return out.sort((a, b) => b.time - a.time);
  }

  /** Removes backup folders older than BACKUP_DAYS. */
  async pruneBackups(): Promise<void> {
    if (!(await this.adapter.exists(this.backupDir))) return;
    const cutoff = new Date(Date.now() - BACKUP_DAYS * DAY_MS).toISOString().slice(0, 10);
    for (const folder of (await this.adapter.list(this.backupDir)).folders) {
      const day = folder.slice(folder.lastIndexOf("/") + 1);
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day < cutoff) {
        await this.adapter.rmdir(folder, true);
        this.lastBackup.clear();
      }
    }
  }
}
