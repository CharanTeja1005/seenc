import { encode, hashOf } from "../src/core/content.ts";
import { sync, type SyncOptions } from "../src/core/sync.ts";
import type { BaseEntry, BaseStore, Listing, Replica } from "../src/core/types.ts";

/** Throws on a chosen write step, to imitate a dropped link or a closed app. */
export class Faults {
  shouldFail: () => boolean = () => false;
  step(): void {
    if (this.shouldFail()) throw new Error("injected failure");
  }
}

/** A device whose files live in memory. */
export class FakeDevice implements Replica {
  files = new Map<string, Uint8Array>();
  backups: { path: string; text: string }[] = [];
  faults: Faults;
  /** Runs just before a sync write, to imitate the user typing. */
  beforeWrite?: (path: string) => void;

  constructor(faults = new Faults()) {
    this.faults = faults;
  }

  // What the user does.
  put(path: string, text: string) {
    this.files.set(path, encode(text));
  }
  get(path: string): string | undefined {
    const data = this.files.get(path);
    return data && new TextDecoder().decode(data);
  }
  del(path: string) {
    this.files.delete(path);
  }
  snapshot(): Record<string, string> {
    return Object.fromEntries([...this.files.keys()].sort().map((p) => [p, this.get(p)!]));
  }

  // What sync does.
  async list(): Promise<Listing> {
    const out: Listing = new Map();
    for (const [path, data] of this.files) out.set(path, await hashOf(data));
    return out;
  }
  async read(path: string) {
    const data = this.files.get(path);
    if (!data) throw new Error(`missing ${path}`);
    return data.slice();
  }
  private async check(path: string, expected: string | null) {
    const data = this.files.get(path);
    const actual = data ? await hashOf(data) : null;
    if (actual !== expected) throw new Error(`${path} changed`);
  }
  async write(path: string, data: Uint8Array, expected: string | null) {
    this.faults.step();
    this.beforeWrite?.(path);
    await this.check(path, expected);
    this.files.set(path, data.slice());
  }
  async remove(path: string, expected: string) {
    this.faults.step();
    await this.check(path, expected);
    this.files.delete(path);
  }
  async backup(path: string, data: Uint8Array) {
    this.faults.step();
    this.backups.push({ path, text: new TextDecoder().decode(data) });
  }
}

export class FakeBase implements BaseStore {
  entries = new Map<string, BaseEntry>();
  faults: Faults;
  constructor(faults = new Faults()) {
    this.faults = faults;
  }
  async load() {
    return new Map(this.entries);
  }
  async set(path: string, entry: BaseEntry) {
    this.faults.step();
    this.entries.set(path, entry);
  }
  async delete(path: string) {
    this.faults.step();
    this.entries.delete(path);
  }
}

/** A main device plus any number of devices that sync with it. */
export function network(...names: string[]) {
  const faults = new Faults();
  const main = new FakeDevice(faults);
  const clients = names.map((name) => {
    const device = new FakeDevice(faults);
    const base = new FakeBase(faults);
    const run = (extra: Partial<SyncOptions> = {}) =>
      sync({ local: device, remote: main, base, deviceName: name, ...extra });
    return { name, device, base, sync: run };
  });
  return { main, clients, faults };
}

/** Laptop (main) and phone that already share the given files. */
export async function paired(files: Record<string, string> = { "a.md": "v0" }) {
  const { main, clients, faults } = network("phone");
  const [{ device: phone, base, sync: run }] = clients;
  for (const [path, text] of Object.entries(files)) main.put(path, text);
  await run();
  return { laptop: main, phone, base, sync: run, faults };
}
