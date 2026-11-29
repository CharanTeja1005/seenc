import type { DataAdapter } from "obsidian";
import type { BaseEntry, BaseStore } from "../core/types.ts";
import { ensureFolder } from "./vault-replica.ts";

/**
 * The last-sync record, kept as a log with one line per change, so saving one
 * file does not rewrite the whole record. It is tidied when loaded.
 */
export class JournalBaseStore implements BaseStore {
  private adapter: DataAdapter;
  private path: string;

  constructor(adapter: DataAdapter, path: string) {
    this.adapter = adapter;
    this.path = path;
  }

  private get temp(): string {
    return `${this.path}.tmp`;
  }

  async load(): Promise<Map<string, BaseEntry>> {
    // The temporary file is only left alone if tidying was interrupted.
    const source = (await this.adapter.exists(this.path)) ? this.path : this.temp;
    const entries = new Map<string, BaseEntry>();
    if (!(await this.adapter.exists(source))) return entries;

    const lines = (await this.adapter.read(source)).split("\n").filter(Boolean);
    let damaged = false;
    for (const line of lines) {
      try {
        const [path, entry] = JSON.parse(line) as [string, BaseEntry | null];
        if (entry) entries.set(path, entry);
        else entries.delete(path);
      } catch {
        damaged = true; // for example, a half-written last line
      }
    }
    if (damaged || source === this.temp || lines.length > entries.size * 2 + 100) {
      await this.rewrite(entries);
    }
    return entries;
  }

  private async rewrite(entries: Map<string, BaseEntry>): Promise<void> {
    const text = [...entries].map((e) => `${JSON.stringify(e)}\n`).join("");
    await this.adapter.write(this.temp, text);
    if (await this.adapter.exists(this.path)) await this.adapter.remove(this.path);
    await this.adapter.rename(this.temp, this.path);
  }

  private async append(path: string, entry: BaseEntry | null): Promise<void> {
    await ensureFolder(this.adapter, this.path);
    const line = `${JSON.stringify([path, entry])}\n`;
    if (await this.adapter.exists(this.path)) await this.adapter.append(this.path, line);
    else await this.adapter.write(this.path, line);
  }

  set(path: string, entry: BaseEntry): Promise<void> {
    return this.append(path, entry);
  }

  delete(path: string): Promise<void> {
    return this.append(path, null);
  }

  async clear(): Promise<void> {
    for (const file of [this.path, this.temp]) {
      if (await this.adapter.exists(file)) await this.adapter.remove(file);
    }
  }
}
