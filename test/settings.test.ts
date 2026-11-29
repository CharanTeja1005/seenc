// Settings, styles and plugins: one way, from the main device.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { encode, hashOf } from "../src/core/content.ts";
import { isSettingFolder, isSettingPath, mirrorSettings } from "../src/core/settings.ts";
import { RemoteVault } from "../src/net/client.ts";
import { SyncServer } from "../src/net/server.ts";
import { nodeLinks } from "../src/obsidian/links.ts";
import { SettingsReplica } from "../src/obsidian/settings-replica.ts";
import { FakeBase, FakeDevice } from "./fakes.ts";

const COPIED = [
  "app.json", "appearance.json", "hotkeys.json", "community-plugins.json", "core-plugins.json",
  "snippets/sidebar.css", "themes/sample theme/theme.css", "icons/pack/a.svg",
  "plugins/dataview/main.js", "plugins/dataview/data.json", "plugins/x/assets/font.woff",
];
const NEVER = [
  // this plugin's own state, and other sync tools
  "plugins/seenc/data.json", "plugins/seenc/main.js", "plugins/SeenC/data.json",
  "plugins/seenc/backups/2026-01-01/1/a.md", "plugins/example-sync/data.json",
  "plugins/obsidian-git/data.json", "plugins/obsidian-livesync/data.json",
  "plugins/remotely-save/data.json",
  // one device's own layout and clutter
  "workspace.json", "workspace-mobile.json", "workspaces.json", "sync.json", ".DS_Store",
  "app.sync-conflict-20240727-1.json", "snippets/a (conflict Phone 0a1b2c3d).css",
  // ways out of, or around, the folder
  "../secret.md", "themes/../../secret.md", "plugins/../seenc/data.json", "/etc/passwd",
  "plugins\\seenc\\data.json", "plugins/seenc./data.json", "plugins/seenc /data.json",
  "plugins/seenc:$DATA/data.json", "plugins/x/.env", "plugins/x/node_modules/a.js",
  "plugins/data.json", "other/file.txt", "Plugins/seenc/data.json", "note.md",
];

test("only settings, styles and plugins are shared", () => {
  assert.deepEqual(COPIED.filter((p) => !isSettingPath(p)), []);
  assert.deepEqual(NEVER.filter((p) => isSettingPath(p)), []);
  assert.equal(isSettingFolder("plugins/seenc"), false);
  assert.equal(isSettingFolder("plugins/dataview"), true);
  assert.equal(isSettingFolder(".."), false);
});

function devices() {
  const main = new FakeDevice();
  const phone = new FakeDevice();
  const base = new FakeBase();
  const run = () => mirrorSettings({ source: main, target: phone, base });
  return { main, phone, base, run };
}

test("a new device takes the main's settings and keeps a copy of what it replaced", async () => {
  const t = devices();
  t.main.put("appearance.json", '{"cssTheme":"sample theme"}');
  t.main.put("themes/sample theme/theme.css", "body{}");
  t.main.put("community-plugins.json", '["dataview","seenc"]');
  t.phone.put("appearance.json", "{}");
  t.phone.put("community-plugins.json", '["obsidian42-brat","seenc"]');
  t.phone.put("plugins/phone-only/main.js", "mine");
  const report = await t.run();
  assert.deepEqual(t.phone.snapshot(), { ...t.main.snapshot(), "plugins/phone-only/main.js": "mine" });
  assert.equal(report.updated.length, 3);
  assert.deepEqual(report.removed, []);
  assert.deepEqual(t.phone.backups.map((b) => b.path).sort(), ["appearance.json", "community-plugins.json"]);
  assert.deepEqual((await t.run()).updated, [], "nothing more to do");
});

test("nothing ever goes back to the main", async () => {
  const t = devices();
  t.main.put("appearance.json", "main");
  t.main.put("plugins/a/main.js", "good code");
  await t.run();
  const before = t.main.snapshot();
  t.phone.put("appearance.json", "phone");
  t.phone.put("plugins/a/main.js", "changed on the phone");
  t.phone.put("plugins/evil/main.js", "new on the phone");
  t.phone.del("appearance.json");
  await t.run();
  await t.run();
  assert.deepEqual(t.main.snapshot(), before);
  assert.deepEqual(t.main.backups, []);
});

test("a change made on the device stays until the main changes that file", async () => {
  const t = devices();
  t.main.put("app.json", "v1");
  t.main.put("appearance.json", "a1");
  await t.run();
  t.phone.put("app.json", "phone choice");
  await t.run();
  assert.equal(t.phone.get("app.json"), "phone choice");
  t.main.put("appearance.json", "a2");
  await t.run();
  assert.equal(t.phone.get("app.json"), "phone choice");
  assert.equal(t.phone.get("appearance.json"), "a2");
  t.main.put("app.json", "v2");
  await t.run();
  assert.equal(t.phone.get("app.json"), "v2");
  assert.ok(t.phone.backups.some((b) => b.text === "phone choice"));
});

test("removal on the main removes only unchanged copies that came from it", async () => {
  const t = devices();
  for (const p of ["app.json", "snippets/old.css", "snippets/tweaked.css"]) t.main.put(p, p);
  await t.run();
  t.phone.put("snippets/tweaked.css", "phone tweak");
  t.phone.put("snippets/phone.css", "phone only");
  t.main.del("snippets/old.css");
  t.main.del("snippets/tweaked.css");
  const report = await t.run();
  assert.deepEqual(report.removed, ["snippets/old.css"]);
  assert.deepEqual(Object.keys(t.phone.snapshot()), ["app.json", "snippets/phone.css", "snippets/tweaked.css"]);
  assert.ok(t.phone.backups.some((b) => b.path === "snippets/old.css"));
});

test("a main that lists no settings removes nothing", async () => {
  const t = devices();
  t.main.put("app.json", "x");
  await t.run();
  t.main.del("app.json");
  await t.run();
  assert.equal(t.phone.get("app.json"), "x");
});

test("the main's plugin list cannot switch Seenc off", async () => {
  const t = devices();
  t.main.put("community-plugins.json", '["dataview"]');
  await t.run();
  assert.deepEqual(JSON.parse(t.phone.get("community-plugins.json")!), ["dataview", "seenc"]);
  assert.deepEqual((await t.run()).updated, []);
  assert.equal(t.main.get("community-plugins.json"), '["dataview"]');
});

test("an interrupted copy finishes next time", async () => {
  const t = devices();
  for (let i = 0; i < 5; i++) t.main.put(`snippets/${i}.css`, `s${i}`);
  let writes = 0;
  t.phone.faults.shouldFail = () => ++writes === 3;
  const first = await t.run();
  assert.equal(first.retry.length, 1);
  t.phone.faults.shouldFail = () => false;
  await t.run();
  assert.deepEqual(t.phone.snapshot(), t.main.snapshot());
});

/** The smallest file adapter over a real folder. */
function diskAdapter(root: string): any {
  const full = (p: string) => `${root}/${p}`;
  const stat = (p: string) => fs.stat(full(p)).catch(() => null);
  return {
    exists: async (p: string) => (await stat(p)) !== null,
    stat: async (p: string) => {
      const s = await stat(p);
      return s && { size: s.size, mtime: s.mtimeMs };
    },
    list: async (folder: string) => {
      const files: string[] = [];
      const folders: string[] = [];
      for (const name of await fs.readdir(full(folder))) {
        const path = `${folder}/${name}`;
        ((await stat(path))?.isDirectory() ? folders : files).push(path);
      }
      return { files, folders };
    },
    readBinary: async (p: string) => new Uint8Array(await fs.readFile(full(p))).buffer,
    writeBinary: (p: string, d: ArrayBuffer) => fs.writeFile(full(p), new Uint8Array(d)),
    mkdir: (p: string) => fs.mkdir(full(p)),
    remove: (p: string) => fs.unlink(full(p)),
  };
}

async function put(path: string, text: string) {
  await fs.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
  await fs.writeFile(path, text);
}

/** A main with a real settings folder, served over the protocol. */
async function served(t: TestContext) {
  const root = await fs.mkdtemp(`${tmpdir()}/seenc-settings-`);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cfg = `${root}/vault/.obsidian`;
  await put(`${cfg}/appearance.json`, "look");
  await put(`${cfg}/snippets/a.css`, "css");
  await put(`${cfg}/plugins/seenc/data.json`, "TOKEN HASHES");
  await put(`${cfg}/plugins/example-sync/data.json`, "SECRET");
  await put(`${root}/outside/private.css`, "outside the vault");
  const adapter = diskAdapter(`${root}/vault`);
  const keep = async () => {};
  const settings = new SettingsReplica(adapter, ".obsidian", keep, nodeLinks(`${root}/vault`, fs));
  const server = new SyncServer({
    vault: new FakeDevice(),
    settings,
    state: { mainId: "m", devices: [{ id: "p", name: "P", addedAt: 0, tokenHash: await hashOf(encode("t")) }] },
    saveState: async () => {},
    onPairRequest: () => {},
    version: () => 1,
  });
  const remote = await RemoteVault.open((r) => server.handle(r), "t");
  const ask = async (url: string, body?: Uint8Array) => {
    const begin = await server.handle({ url: "/v1/session/begin", token: "t" });
    const session = JSON.parse(new TextDecoder().decode(begin.body)).session;
    await server.handle({ url: "/v1/settings/list", token: "t", session });
    return server.handle({ url, token: "t", session, body });
  };
  return { root, cfg, remote, ask, settings, server };
}

test("the main shares only settings, and never private files", async (t) => {
  const s = await served(t);
  const source = s.remote.settings();
  assert.deepEqual([...(await source.list()).keys()].sort(), ["appearance.json", "snippets/a.css"]);
  assert.equal(new TextDecoder().decode(await source.read("snippets/a.css")), "css");
  for (const path of ["plugins/seenc/data.json", "plugins/example-sync/data.json",
    "plugins/SEENC/data.json", "../note.md", "snippets/../plugins/seenc/data.json"]) {
    await assert.rejects(source.read(path), /Not a shared setting/, path);
  }
});

test("there is no way to change the main's settings from outside", async (t) => {
  const s = await served(t);
  const body = encode("evil");
  const hash = await hashOf(body);
  for (const url of [
    `/v1/commit?path=.obsidian%2Fplugins%2Fx%2Fmain.js&hash=${hash}`,
    `/v1/remove?path=.obsidian%2Fappearance.json&expected=${await hashOf(encode("look"))}`,
    "/v1/settings/commit?path=appearance.json",
    "/v1/settings/remove?path=appearance.json",
    "/v1/settings/upload",
  ]) {
    await s.ask("/v1/upload?offset=0", body);
    assert.notEqual((await s.ask(url)).status, 200, url);
  }
  assert.equal(await fs.readFile(`${s.cfg}/appearance.json`, "utf8"), "look");
  await assert.rejects(fs.stat(`${s.cfg}/plugins/x`));
});

test("a linked theme or snippet is not shared, and copies elsewhere stay", async (t) => {
  const s = await served(t);
  const phone = new FakeDevice();
  const base = new FakeBase();
  const run = () => mirrorSettings({ source: s.remote.settings(), target: phone, base });
  await run();
  assert.equal(phone.get("snippets/a.css"), "css");
  await fs.rm(`${s.cfg}/snippets`, { recursive: true });
  await fs.symlink(`${s.root}/outside`, `${s.cfg}/snippets`);
  const report = await run();
  assert.equal(phone.get("snippets/a.css"), "css", "not treated as removed");
  assert.equal(phone.get("snippets/private.css"), undefined);
  assert.deepEqual(report.removed, []);
});

test("a settings folder that is itself a link is not shared", async (t) => {
  const s = await served(t);
  await fs.rename(s.cfg, `${s.root}/real-settings`);
  await fs.symlink(`${s.root}/real-settings`, s.cfg);
  assert.deepEqual([...(await s.remote.settings().list()).keys()], []);
});

test("an older main leaves notes working and says why settings did not copy", async () => {
  const server = new SyncServer({
    vault: new FakeDevice(),
    state: { mainId: "m", devices: [{ id: "p", name: "P", addedAt: 0, tokenHash: await hashOf(encode("t")) }] },
    saveState: async () => {},
    onPairRequest: () => {},
    version: () => 1,
  });
  const remote = await RemoteVault.open((r) => server.handle(r), "t");
  await assert.rejects(remote.settings().list());
  assert.equal((await remote.list()).size, 0, "the session still works");
});
