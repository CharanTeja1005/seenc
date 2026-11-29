// This device's settings folder, through Obsidian's file adapter.
import type { DataAdapter } from "obsidian";
import { hashOf } from "../core/content.ts";
import { ChangedError } from "../core/files.ts";
import { linkMatcher } from "../core/paths.ts";
import { isSettingFolder, isSettingPath } from "../core/settings.ts";
import type { Listing, Replica } from "../core/types.ts";
import type { Links } from "./links.ts";
import { ensureFolder, toBuffer } from "./vault-replica.ts";

export class SettingsReplica implements Replica {
  private hashes = new Map<string, { mtime: number; size: number; hash: string }>();
  private found: string[] = [];
  private adapter: DataAdapter;
  /** The settings folder, usually ".obsidian". */
  private root: string;
  private keep: (path: string, data: Uint8Array) => Promise<void>;
  private finder?: Links;

  constructor(
    adapter: DataAdapter,
    root: string,
    keep: (path: string, data: Uint8Array) => Promise<void>,
    finder?: Links,
  ) {
    this.adapter = adapter;
    this.root = root;
    this.keep = keep;
    this.finder = finder;
  }

  /** Paths given and returned are relative to the settings folder. */
  async list(): Promise<Listing> {
    const out: Listing = new Map();
    const linked: string[] = [];
    this.found = linked;
    // A settings folder that is itself a link is left alone.
    if ((await this.finder?.through(this.root)) !== undefined) return out;
    const relative = (path: string) => path.slice(this.root.length + 1);

    const walk = async (folder: string) => {
      const links = ((await this.finder?.within(folder)) ?? []).map(relative);
      linked.push(...links.filter((p) => isSettingPath(p) || isSettingFolder(p)));
      const isLinked = linkMatcher(links);
      const found = await this.adapter.list(folder);
      for (const full of found.files) {
        const path = relative(full);
        if (!isSettingPath(path) || isLinked(path)) continue;
        const stat = await this.adapter.stat(full);
        if (!stat) continue;
        let known = this.hashes.get(path);
        if (!known || known.mtime !== stat.mtime || known.size !== stat.size) {
          const data = new Uint8Array(await this.adapter.readBinary(full));
          known = { mtime: stat.mtime, size: stat.size, hash: await hashOf(data) };
          this.hashes.set(path, known);
        }
        out.set(path, known.hash);
      }
      for (const full of found.folders) {
        const path = relative(full);
        if (isSettingFolder(path) && !isLinked(path)) await walk(full);
      }
    };
    await walk(this.root);
    return out;
  }

  async links(): Promise<string[]> {
    return this.found;
  }

  private async full(path: string): Promise<string> {
    if (!isSettingPath(path)) throw new Error(`${path} is not a shared setting`);
    const full = `${this.root}/${path}`;
    const link = await this.finder?.through(full);
    if (link !== undefined) throw new Error(`${link} is a link, so Seenc leaves it alone`);
    return full;
  }

  async read(path: string): Promise<Uint8Array> {
    return new Uint8Array(await this.adapter.readBinary(await this.full(path)));
  }

  private async check(path: string, full: string, expected: string | null): Promise<void> {
    const exists = await this.adapter.exists(full);
    const actual = exists ? await hashOf(new Uint8Array(await this.adapter.readBinary(full))) : null;
    if (actual !== expected) throw new ChangedError(path);
  }

  async write(path: string, data: Uint8Array, expected: string | null): Promise<void> {
    const full = await this.full(path);
    await this.check(path, full, expected);
    await ensureFolder(this.adapter, full);
    await this.adapter.writeBinary(full, toBuffer(data));
    this.hashes.delete(path);
  }

  async remove(path: string, expected: string): Promise<void> {
    const full = await this.full(path);
    await this.check(path, full, expected);
    await this.adapter.remove(full);
    this.hashes.delete(path);
  }

  /** Saved with the note backups, under the settings folder's name. */
  backup(path: string, data: Uint8Array): Promise<void> {
    return this.keep(`${this.root}/${path}`, data);
  }
}
