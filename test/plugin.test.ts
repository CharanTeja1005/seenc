// Runs two copies of the BUILT plugin against a stand-in for Obsidian: one as
// the laptop, one as the phone. This is not real Obsidian.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { networkInterfaces, tmpdir } from "node:os";
import { test } from "node:test";
import { isTailscaleIp } from "../src/net/http.ts";
import { FakeDevice } from "./fakes.ts";

const require = createRequire(import.meta.url);
const hasTailscale = Object.values(networkInterfaces())
  .flat()
  .some((i) => i?.family === "IPv4" && isTailscaleIp(i.address));

/** Buttons to press when a window opens, keyed by its title. */
const answers = new Map<string, string>();
const windows: string[] = [];
const notices: string[] = [];
const openWindows: any[] = [];
const platform = { isDesktopApp: true, isMobile: false };
/** Not the real port, so a running Obsidian is never touched. */
const TEST_PORT = 27999;
/** Set to make one request fail, like a short drop in the connection. */
let dropOnce = "";

type Button = { label: string; row: string; click: () => unknown };
const chain = (extra: object = {}): any => {
  const proxy: any = new Proxy(extra, {
    get: (target: any, key) => (key in target ? target[key] : key === "then" ? undefined : () => proxy),
  });
  return proxy;
};

class Setting {
  container: { buttons: Button[] };
  descEl = chain();
  constructor(container: { buttons: Button[] }) {
    this.container = container;
  }
  name = "";
  setName(name: string) { this.name = name; return this; }
  setDesc() { return this; }
  addText(build: (t: unknown) => void) { build(chain()); return this; }
  addDropdown(build: (t: unknown) => void) { build(chain()); return this; }
  addToggle(build: (t: unknown) => void) { build(chain()); return this; }
  addButton(build: (b: unknown) => void) {
    const button: Button = { label: "", row: this.name, click: () => {} };
    const api: any = chain({
      setButtonText: (label: string) => ((button.label = label), api),
      onClick: (click: Button["click"]) => ((button.click = click), api),
    });
    build(api);
    this.container.buttons.push(button);
    return this;
  }
}

const element = (): any => {
  const el = {
    buttons: [] as Button[],
    empty: () => void (el.buttons.length = 0),
    setText() {},
    createEl: (tag: string, options?: { attr?: { src?: string } }) => {
      if (tag === "img") brand.images.push(options?.attr?.src ?? "");
      return chain();
    },
    // Rows inside the window share its list of buttons.
    createDiv: () => el,
  };
  return el;
};

class Modal {
  contentEl = element();
  title = "";
  titleEl = { setText: (t: string) => (this.title = t) };
  constructor(_app: unknown) {}
  onOpen() {}
  onClose() {}
  open() {
    this.onOpen();
    windows.push(this.title);
    openWindows.push(this);
    // Some windows add their buttons a moment after opening.
    setTimeout(async () => {
      const press = this.contentEl.buttons.find((b: Button) => b.label === answers.get(this.title));
      await press?.click();
      if (!press) this.close();
    }, 30);
  }
  close() { this.onClose(); }
}

class Plugin {
  app: any;
  manifest = { id: "seenc", dir: ".obsidian/plugins/seenc" };
  saved: unknown = null;
  constructor(app: unknown) { this.app = app; }
  async loadData() { return this.saved; }
  async saveData(data: unknown) { this.saved = structuredClone(data); }
  addRibbonIcon(icon: string) {
    assert.ok(brand.icons.has(icon), "register the icon before adding the button");
    brand.ribbon = icon;
  }
  addCommand() {}
  addSettingTab(tab: any) { this.app.tab = tab; }
  registerEvent() {}
  registerDomEvent() {}
  registerInterval(id: NodeJS.Timeout) { clearInterval(id); }
}

/** What the plugin showed of its logo. */
const brand = { icons: new Map<string, string>(), ribbon: "", images: [] as string[] };

class FileSystemAdapter {
  root = "";
  getBasePath() { return this.root; }
}

const obsidian = {
  FileSystemAdapter,
  addIcon: (id: string, svg: string) => void brand.icons.set(id, svg),
  Plugin,
  Modal,
  Setting,
  PluginSettingTab: class { containerEl = element(); constructor(_a: unknown, _p: unknown) {} },
  Notice: class { constructor(m: string) { notices.push(m); } },
  Platform: platform,
  requestUrl: async (r: any) => {
    if (dropOnce && r.url.includes(dropOnce)) {
      dropOnce = "";
      throw new Error("connection lost");
    }
    const url = r.url.replace(":27183/", `:${TEST_PORT}/`);
    assert.ok(url.includes(`:${TEST_PORT}/`), url);
    const reply = await fetch(url, { method: r.method, headers: r.headers, body: r.body });
    return { status: reply.status, arrayBuffer: await reply.arrayBuffer() };
  },
};

/** Obsidian's file adapter over an in-memory device. */
function adapterFor(device: FakeDevice) {
  const folders = new Set<string>();
  const parent = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf("/")));
  const allFolders = () => {
    const out = new Set(folders);
    for (const file of device.files.keys()) {
      for (let p = parent(file); p; p = parent(p)) out.add(p);
    }
    return out;
  };
  const adapter = {
    exists: async (p: string) => device.files.has(p) || allFolders().has(p),
    list: async (folder: string) => ({
      files: [...device.files.keys()].filter((f) => parent(f) === folder),
      folders: [...allFolders()].filter((f) => parent(f) === folder),
    }),
    stat: async (p: string) => {
      const data = device.files.get(p);
      // The data object changes on every write, so it stands in for mtime.
      return data ? { type: "file", size: data.length, mtime: stamp(data) } : null;
    },
    read: async (p: string) => new TextDecoder().decode(await device.read(p)),
    readBinary: async (p: string) => (await device.read(p)).buffer,
    write: async (p: string, text: string) => device.put(p, text),
    writeBinary: async (p: string, data: ArrayBuffer) => void device.files.set(p, new Uint8Array(data.slice(0))),
    append: async (p: string, text: string) => device.put(p, (device.get(p) ?? "") + text),
    process: async (p: string, change: (s: string) => string) => device.put(p, change(device.get(p)!)),
    mkdir: async (p: string) => void folders.add(p),
    remove: async (p: string) => void device.files.delete(p),
    rename: async (from: string, to: string) => {
      device.files.set(to, device.files.get(from)!);
      device.files.delete(from);
    },
    trashLocal: async (p: string) => {
      device.files.set(`.trash/${p}`, device.files.get(p)!);
      device.files.delete(p);
    },
    rmdir: async (folder: string) => {
      for (const file of [...device.files.keys()]) {
        if (file.startsWith(`${folder}/`)) device.files.delete(file);
      }
      for (const f of [...folders]) if (f === folder || f.startsWith(`${folder}/`)) folders.delete(f);
    },
  };
  return adapter;
}
const stamps = new WeakMap<object, number>();
let clock = 0;
const stamp = (o: object) => stamps.get(o) ?? (stamps.set(o, ++clock), clock);

const notesOn = (d: FakeDevice) =>
  Object.fromEntries(Object.entries(d.snapshot()).filter(([p]) => !p.startsWith(".")));

test("built plugin: pair, first sync, edit, delete, conflict", { skip: !hasTailscale && "needs Tailscale" }, async (t) => {
  const Module = require("module");
  const load = Module._load;
  const http = require("http");
  const testHttp = {
    ...http,
    createServer: (...args: unknown[]) => {
      const server = http.createServer(...args);
      const listen = server.listen.bind(server);
      server.listen = (_port: number, ...more: unknown[]) => listen(TEST_PORT, ...more);
      return server;
    },
  };
  Module._load = (id: string, ...rest: unknown[]) =>
    id === "obsidian" ? obsidian : id === "http" ? testHttp : load(id, ...rest);
  const g = globalThis as any;
  g.window = globalThis;
  let reloads = 0;
  g.location = { reload: () => void reloads++ };
  g.document = { visibilityState: "visible" };
  const SeencPlugin = require("../dist/main.js").default;

  const start = async (device: FakeDevice, desktop: boolean) => {
    platform.isDesktopApp = desktop;
    platform.isMobile = !desktop;
    let ready!: () => unknown;
    const adapter = desktop
      ? Object.assign(new FileSystemAdapter(), adapterFor(device), { root: laptopRoot })
      : adapterFor(device);
    const plugin = new SeencPlugin({
      vault: { adapter, on: () => ({}), configDir: ".obsidian" },
      workspace: { on: () => ({}), onLayoutReady: (f: () => unknown) => (ready = f) },
    });
    await plugin.onload();
    ready();
    await new Promise((r) => setTimeout(r, 200));
    return plugin;
  };

  // Only the link itself is on disk, so the plugin can detect it.
  const laptopRoot = mkdtempSync(`${tmpdir()}/seenc-plugin-`);
  t.after(() => rmSync(laptopRoot, { recursive: true, force: true }));
  symlinkSync("/nowhere", `${laptopRoot}/Linked`);

  const laptopFiles = new FakeDevice();
  const phoneFiles = new FakeDevice();
  laptopFiles.put("Daily/today.md", "Milk\nEggs\nBread\nRice");
  laptopFiles.put("keep.md", "keep");
  laptopFiles.put(".obsidian/app.json", "{}");
  laptopFiles.put(".obsidian/appearance.json", '{"cssTheme":"sample theme"}');
  laptopFiles.put(".obsidian/community-plugins.json", '["dataview","seenc"]');
  laptopFiles.put(".obsidian/themes/sample theme/theme.css", "body { color: teal }");
  laptopFiles.put(".obsidian/snippets/sidebar.css", ".nav {}");
  laptopFiles.put(".obsidian/plugins/dataview/main.js", "x".repeat(2_500_000)); // several chunks
  laptopFiles.put(".obsidian/plugins/dataview/manifest.json", '{"id":"dataview"}');
  laptopFiles.put(".obsidian/plugins/example-sync/data.json", '{"token":"secret"}');
  laptopFiles.put(".obsidian/workspace.json", "laptop layout");
  // What a fresh phone vault already has.
  phoneFiles.put(".obsidian/appearance.json", "{}");
  phoneFiles.put(".obsidian/community-plugins.json", '["obsidian42-brat","seenc"]');

  const laptop = await start(laptopFiles, true);
  t.after(() => laptop.onunload());
  assert.match(laptop.status, /^Main device\. Listening on 100\./);
  const code = laptop.newPairingCode();

  const phone = await start(phoneFiles, false);
  t.after(() => phone.onunload());
  const settle = () => new Promise((r) => setTimeout(r, 100));
  answers.set("Add this device?", "Approve");
  answers.set("First sync", "Start");
  // Windows open on whichever device asks, so the desktop flag no longer matters.
  answers.set("Reload to finish", "Reload now");
  await phone.pair(code, "Phone");
  await settle();
  assert.deepEqual(windows, ["Add this device?", "First sync", "Reload to finish"]);
  assert.equal(reloads, 1, "the phone offered to reload, and did");
  // Out of the box: settings, theme, snippet and plugin arrive with the notes.
  for (const path of [
    "app.json", "appearance.json", "community-plugins.json", "themes/sample theme/theme.css",
    "snippets/sidebar.css", "plugins/dataview/main.js", "plugins/dataview/manifest.json",
  ]) {
    assert.equal(phoneFiles.get(`.obsidian/${path}`), laptopFiles.get(`.obsidian/${path}`), path);
  }
  assert.equal(phoneFiles.get(".obsidian/plugins/example-sync/data.json"), undefined);
  assert.equal(phoneFiles.get(".obsidian/workspace.json"), undefined);
  assert.equal(phoneFiles.get(".obsidian/plugins/seenc/data.json"), undefined);
  assert.deepEqual(notesOn(phoneFiles), notesOn(laptopFiles), phone.status);
  assert.ok(notices.some((n) => n.includes("Linked (linked)")), "the link is reported");
  laptopFiles.put("Linked/outside.md", "not part of the vault");
  await phone.syncNow(true);
  assert.equal(phoneFiles.get("Linked/outside.md"), undefined, "nothing comes through a link");
  laptopFiles.del("Linked/outside.md");

  phoneFiles.put("Daily/today.md", "Milk 2\nEggs\nBread\nRice");
  laptopFiles.put("Daily/today.md", "Milk\nEggs\nBread\nRice 5");
  phoneFiles.put("new.md", "from phone");
  await phone.syncNow(true);
  assert.equal(laptopFiles.get("Daily/today.md"), "Milk 2\nEggs\nBread\nRice 5", phone.status);
  assert.deepEqual(notesOn(phoneFiles), notesOn(laptopFiles));

  phoneFiles.del("new.md");
  await phone.syncNow(true);
  assert.equal(laptopFiles.get("new.md"), undefined, phone.status);
  assert.equal(laptopFiles.get(".trash/new.md"), "from phone");

  phoneFiles.put("keep.md", "phone version");
  laptopFiles.put("keep.md", "laptop version");
  await phone.syncNow(true);
  const [copy] = await phone.conflictCopies();
  assert.equal(laptopFiles.get(copy), "phone version");
  assert.ok(Object.keys(phoneFiles.snapshot()).some((p) => p.startsWith(".obsidian/plugins/seenc/backups/")));

  answers.set("Sync conflicts", "Use the copy");
  phone.openConflicts();
  await settle();
  await phone.syncNow(true);
  assert.equal(laptopFiles.get("keep.md"), "phone version", phone.status);
  assert.deepEqual(notesOn(phoneFiles), notesOn(laptopFiles));
  assert.deepEqual(await laptop.conflictCopies(), []);

  // Two versions saved in the same millisecond are both kept.
  const realNow = Date.now;
  const frozen = realNow();
  Date.now = () => frozen;
  await phone.replica.backup("twice.md", new TextEncoder().encode("first"));
  await phone.replica.backup("twice.md", new TextEncoder().encode("second"));
  Date.now = realNow;
  const twice = (await phone.replica.listBackups()).filter((b: any) => b.path === "twice.md");
  assert.deepEqual(twice.map((b: any) => phoneFiles.get(b.file)).sort(), ["first", "second"]);

  // The phone saved the version it had before its own delete, and can restore it.
  const saved = (await phone.replica.listBackups()).find((b: any) => b.path === "new.md");
  assert.ok(saved, "the phone keeps its own deleted note");
  // Hold the window open, so the test can pick the row for this note.
  const autoClose = Modal.prototype.close;
  Modal.prototype.close = () => {};
  phone.openBackups();
  await settle();
  const view = openWindows.at(-1)!;
  await view.contentEl.buttons.find((b: Button) => b.label === "View" && b.row === "new.md")!.click();
  await settle();
  Modal.prototype.close = autoClose;
  await view.contentEl.buttons.find((b: Button) => b.label === "Restore this version")!.click();
  await phone.syncNow(true);
  assert.equal(phoneFiles.get("new.md"), "from phone", "restored on the phone");
  assert.equal(laptopFiles.get("new.md"), "from phone", "and synced to the laptop");
  assert.deepEqual(notesOn(phoneFiles), notesOn(laptopFiles));

  // Only backups older than 10 days are removed.
  const dir = ".obsidian/plugins/seenc/backups";
  const day = (ago: number) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
  phoneFiles.put(`${dir}/${day(12)}/1/old.md`, "old");
  phoneFiles.put(`${dir}/${day(9)}/2/recent.md`, "recent");
  await phone.replica.pruneBackups();
  assert.equal(phoneFiles.get(`${dir}/${day(12)}/1/old.md`), undefined);
  assert.equal(phoneFiles.get(`${dir}/${day(9)}/2/recent.md`), "recent");

  // The settings screens render for both roles.
  platform.isDesktopApp = true;
  laptop.app.tab.display();
  platform.isDesktopApp = false;
  phone.app.tab.display();

  // The logo is inside the built file, on the button and on the settings page.
  assert.match(brand.icons.get(brand.ribbon) ?? "", /<image href="data:image\/png;base64,/);
  assert.match(brand.images.at(-1) ?? "", /^data:image\/webp;base64,/);

  // A short drop in the middle of a sync is retried without anyone doing anything.
  for (const route of ["/v1/list", "/v1/read"]) {
    const text = `changed before a drop at ${route}`;
    laptopFiles.put("keep.md", text);
    (laptop as any).onVaultChange();
    dropOnce = route;
    await (phone as any).poll();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(dropOnce, "", "the drop happened");
    assert.notEqual(phoneFiles.get("keep.md"), text);
    // The connection is back. Nothing else changes, and nobody taps anything.
    for (let i = 0; i < 12 && phoneFiles.get("keep.md") !== text; i++) {
      await new Promise((r) => setTimeout(r, 500));
      await (phone as any).poll();
    }
    assert.equal(phoneFiles.get("keep.md"), text, `retried after a drop at ${route}`);
  }

  // A rename on the laptop to a skipped name leaves the phone's copy, and says so.
  laptopFiles.put("Why.md", "keep me");
  await phone.syncNow(true);
  laptopFiles.put("Why?.md", "keep me");
  laptopFiles.del("Why.md");
  await phone.syncNow(true);
  assert.equal(phoneFiles.get("Why.md"), "keep me", phone.status);
  assert.ok(notices.some((n) => n.includes("Why.md -> Why?.md")), "the user is told");
  assert.match(phone.status, /1 old copies kept/);

  // A later change of style on the laptop follows. A change on the phone does not go back.
  laptopFiles.put(".obsidian/snippets/sidebar.css", ".nav { color: red }");
  phoneFiles.put(".obsidian/app.json", '{"phone":true}');
  const windowsBefore = windows.length;
  await phone.syncNow(true);
  assert.equal(phoneFiles.get(".obsidian/snippets/sidebar.css"), ".nav { color: red }");
  assert.equal(laptopFiles.get(".obsidian/app.json"), "{}");
  assert.equal(phoneFiles.get(".obsidian/app.json"), '{"phone":true}');
  assert.equal(windows.length, windowsBefore, "later changes do not open a window");
  assert.ok(notices.some((n) => n.includes("Reload Obsidian to apply")));

  // A replaced setting can be restored from the backups.
  const old = (await phone.replica.listBackups()).find(
    (b: any) => b.path === ".obsidian/snippets/sidebar.css",
  );
  assert.ok(old, "the old style was saved");
  Modal.prototype.close = () => {};
  phone.openBackups();
  await settle();
  const list = openWindows.at(-1)!;
  await list.contentEl.buttons.find((b: Button) => b.label === "View" && b.row === old.path)!.click();
  await settle();
  Modal.prototype.close = autoClose;
  await list.contentEl.buttons.find((b: Button) => b.label === "Restore this version")!.click();
  await settle();
  assert.equal(phoneFiles.get(".obsidian/snippets/sidebar.css"), ".nav {}", notices.at(-1));
  assert.equal(laptopFiles.get(".obsidian/snippets/sidebar.css"), ".nav { color: red }");

  // Switched off, nothing in the settings folder is touched.
  phone.data.copySettings = false;
  laptopFiles.put(".obsidian/appearance.json", "new look");
  await phone.syncNow(true);
  assert.notEqual(phoneFiles.get(".obsidian/appearance.json"), "new look");
  phone.data.copySettings = true;

  // Removing the phone on the laptop blocks it.
  await laptop.server.removeDevice(laptop.data.mainState.devices[0].id);
  phoneFiles.put("after.md", "x");
  await phone.syncNow(true);
  assert.match(phone.status, /not paired/);
  assert.equal(laptopFiles.get("after.md"), undefined);
});
