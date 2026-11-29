// Linked files and folders, using real links on a real disk.
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { test, type TestContext } from "node:test";
import { encode, hashOf } from "../src/core/content.ts";
import { sync } from "../src/core/sync.ts";
import { RemoteVault } from "../src/net/client.ts";
import { SyncServer } from "../src/net/server.ts";
import { nodeLinks } from "../src/obsidian/links.ts";
import { VaultReplica } from "../src/obsidian/vault-replica.ts";
import { FakeBase, FakeDevice } from "./fakes.ts";

/** A file adapter that follows links without noticing them: the worst case. */
function diskAdapter(root: string): any {
  const full = (path: string) => (path ? `${root}/${path}` : root);
  const stat = (path: string) => fs.stat(full(path)).catch(() => null);
  const read = (path: string) => fs.readFile(full(path), "utf8");
  return {
    exists: async (path: string) => (await stat(path)) !== null,
    stat: async (path: string) => {
      const found = await stat(path);
      return found && { size: found.size, mtime: found.mtimeMs };
    },
    list: async (folder: string) => {
      const files: string[] = [];
      const folders: string[] = [];
      for (const name of await fs.readdir(full(folder))) {
        const path = folder ? `${folder}/${name}` : name;
        // A broken link is listed as a file.
        ((await stat(path))?.isDirectory() ? folders : files).push(path);
      }
      return { files, folders };
    },
    read,
    readBinary: async (path: string) => new Uint8Array(await fs.readFile(full(path))).buffer,
    writeBinary: (path: string, data: ArrayBuffer) => fs.writeFile(full(path), new Uint8Array(data)),
    process: async (path: string, change: (text: string) => string) =>
      fs.writeFile(full(path), change(await read(path))),
    mkdir: (path: string) => fs.mkdir(full(path)),
    trashLocal: async (path: string) => {
      await fs.mkdir(dirname(full(`.trash/${path}`)), { recursive: true });
      await fs.rename(full(path), full(`.trash/${path}`));
    },
  };
}

async function put(root: string, path: string, text: string) {
  await fs.mkdir(dirname(`${root}/${path}`), { recursive: true });
  await fs.writeFile(`${root}/${path}`, text);
}

/** Every file under a folder, with its text. */
async function contents(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await fs.readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = `${entry.parentPath}/${entry.name}`;
    out[path.slice(root.length + 1)] = await fs.readFile(path, "utf8");
  }
  return out;
}

/** A main vault on disk, a folder outside it, and a phone syncing over the protocol. */
async function setup(t: TestContext) {
  const temp = await fs.mkdtemp(`${tmpdir()}/seenc-links-`);
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const root = `${temp}/vault`;
  const outside = `${temp}/outside`;
  await put(root, "keep.md", "keep");
  await put(outside, "secret.md", "work secret");

  const main = new VaultReplica(diskAdapter(root), ".obsidian/plugins/seenc", () => false,
    nodeLinks(root, fs));
  const server = new SyncServer({
    vault: main,
    state: {
      mainId: "m",
      devices: [{ id: "p", name: "Phone", addedAt: 0, tokenHash: await hashOf(encode("token")) }],
    },
    saveState: async () => {},
    onPairRequest: () => {},
    version: () => 1,
  });
  const phone = new FakeDevice();
  const base = new FakeBase();
  const run = async () => {
    const remote = await RemoteVault.open((request) => server.handle(request), "token");
    const report = await sync({ local: phone, remote, base, deviceName: "Phone" });
    await remote.close();
    return report;
  };
  return { root, outside, main, phone, base, run };
}

const linkedPaths = (report: { skipped: { path: string; reason: string }[] }) =>
  report.skipped.filter((s) => s.reason === "linked").map((s) => s.path).sort();

test("linked folders and files are skipped and reported", async (t) => {
  const s = await setup(t);
  await fs.symlink(s.outside, `${s.root}/Work link`);
  await fs.mkdir(`${s.root}/Notes`);
  await fs.symlink(`${s.outside}/secret.md`, `${s.root}/Notes/file link.md`);
  await fs.symlink(`${s.outside}/gone`, `${s.root}/broken`);

  const report = await s.run();
  assert.deepEqual(s.phone.snapshot(), { "keep.md": "keep" });
  assert.deepEqual(linkedPaths(report), ["Notes/file link.md", "Work link", "broken"]);
  assert.deepEqual(report.retry, []);
});

test("a synced folder that turns into a link is not treated as deleted", async (t) => {
  const s = await setup(t);
  await put(s.root, "Work/secret.md", "vault copy");
  await s.run();
  assert.equal(s.phone.get("Work/secret.md"), "vault copy");

  await fs.rm(`${s.root}/Work`, { recursive: true });
  await fs.symlink(s.outside, `${s.root}/Work`);
  const report = await s.run();
  assert.equal(s.phone.get("Work/secret.md"), "vault copy", "the phone keeps its copy");
  assert.deepEqual(report.deleted, []);
  assert.ok(s.base.entries.has("Work/secret.md"), "and its last-sync record");
});

test("phone edits, new files and deletes never reach through a link", async (t) => {
  const s = await setup(t);
  await put(s.root, "Work/secret.md", "work secret");
  await put(s.root, "Work/other.md", "other");
  await s.run();
  await fs.rm(`${s.root}/Work`, { recursive: true });
  await put(s.outside, "other.md", "other");
  await fs.symlink(s.outside, `${s.root}/Work`);
  const before = await contents(s.outside);

  s.phone.put("Work/secret.md", "edited on phone");
  s.phone.del("Work/other.md");
  s.phone.put("Work/new.md", "new on phone");
  s.phone.put("work/deeper/also.md", "different capitals");
  await s.run();
  await s.run();
  assert.deepEqual(await contents(s.outside), before);
  assert.deepEqual((await fs.readdir(s.outside)).sort(), ["other.md", "secret.md"]);
  assert.equal(s.phone.get("Work/new.md"), "new on phone");
});

test("the main refuses to read, write or remove through a link", async (t) => {
  const s = await setup(t);
  await fs.symlink(s.outside, `${s.root}/Work`);
  const hash = await hashOf(encode("work secret"));
  const refused = /Work is a link/;

  await assert.rejects(s.main.read("Work/secret.md"), refused);
  await assert.rejects(s.main.write("Work/secret.md", encode("x"), hash), refused);
  await assert.rejects(s.main.write("Work/a/b/new.md", encode("x"), null), refused);
  await assert.rejects(s.main.remove("Work/secret.md", hash), refused);
  assert.deepEqual(await contents(s.outside), { "secret.md": "work secret" });
  assert.deepEqual(await fs.readdir(s.outside), ["secret.md"], "no folders made outside");
});

test("a phone note moved into a linked folder name keeps the laptop's copy", async (t) => {
  const s = await setup(t);
  await fs.symlink(s.outside, `${s.root}/Work`);
  s.phone.put("attempt.md", "important");
  await s.run();
  s.phone.put("Work/attempt.md", "important");
  s.phone.del("attempt.md");
  const report = await s.run();
  assert.equal((await contents(s.root))["attempt.md"], "important");
  assert.deepEqual(report.deleted, []);
  assert.deepEqual(await fs.readdir(s.outside), ["secret.md"]);
});
