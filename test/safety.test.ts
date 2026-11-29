import { retryDelay } from "../src/core/retry.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { encode } from "../src/core/content.ts";
import { conflictPath, isConflictPath } from "../src/core/paths.ts";
import { MAX_UNCONFIRMED_DELETES } from "../src/core/sync.ts";
import { network, paired } from "./fakes.ts";

const NOTE = "Milk\nEggs\nBread\nRice";

test("edits to different lines are merged", async () => {
  const t = await paired({ "list.md": NOTE });
  t.phone.put("list.md", "Milk 2\nEggs\nBread\nRice");
  t.laptop.put("list.md", "Milk\nEggs\nBread\nRice 5");
  const report = await t.sync();
  assert.deepEqual(report.merged, ["list.md"]);
  assert.equal(t.phone.get("list.md"), "Milk 2\nEggs\nBread\nRice 5");
  assert.equal(t.laptop.get("list.md"), "Milk 2\nEggs\nBread\nRice 5");
});

test("Windows line endings survive a merge", async () => {
  const t = await paired({ "list.md": "a\r\nb\r\nc\r\nd\r\n" });
  t.phone.put("list.md", "A\r\nb\r\nc\r\nd\r\n");
  t.laptop.put("list.md", "a\r\nb\r\nc\r\nD\r\n");
  await t.sync();
  assert.equal(t.phone.get("list.md"), "A\r\nb\r\nc\r\nD\r\n");
});

for (const [kind, path, header] of [
  ["Excalidraw (by name)", "d.excalidraw.md", ""],
  ["Excalidraw (by content)", "drawing.md", "---\nexcalidraw-plugin: parsed\n---\n"],
  ["non-Markdown", "data.json", ""],
]) {
  test(`${kind} files are never line-merged`, async () => {
    const t = await paired({ [path]: header + NOTE });
    t.phone.put(path, header + "Milk 2\nEggs\nBread\nRice");
    t.laptop.put(path, header + "Milk\nEggs\nBread\nRice 5");
    const report = await t.sync();
    assert.equal(report.merged.length, 0);
    assert.equal(report.conflicts.length, 1);
  });
}

test("first sync never deletes, and keeps both versions of a clash", async () => {
  const { main, clients: [phone] } = network("phone");
  main.put("shared.md", "laptop");
  main.put("laptop-only.md", "l");
  phone.device.put("shared.md", "phone");
  phone.device.put("phone-only.md", "p");
  const report = await phone.sync();
  assert.equal(report.deleted.length, 0);
  assert.equal(report.conflicts.length, 1);
  assert.deepEqual(phone.device.snapshot(), main.snapshot());
  assert.equal(Object.keys(main.snapshot()).length, 4);
});

test("a lost last-sync record brings files back instead of deleting", async () => {
  const t = await paired({ "a.md": "a", "keep.md": "k" });
  t.phone.del("a.md");
  t.base.entries.clear();
  await t.sync();
  assert.equal(t.phone.get("a.md"), "a");
});

test("an empty file list stops the sync", async () => {
  const t = await paired({ "a.md": "a" });
  t.phone.del("a.md");
  await assert.rejects(t.sync(), { name: "EmptySideError" });
  assert.equal(t.laptop.get("a.md"), "a");
});

test("many deletes are held until confirmed", async () => {
  const files: Record<string, string> = { "keep.md": "k" };
  for (let i = 0; i <= MAX_UNCONFIRMED_DELETES; i++) files[`${i}.md`] = `${i}`;
  const t = await paired(files);
  for (let i = 0; i <= MAX_UNCONFIRMED_DELETES; i++) t.phone.del(`${i}.md`);

  const held = await t.sync();
  assert.equal(held.heldDeletes.length, MAX_UNCONFIRMED_DELETES + 1);
  assert.equal(t.laptop.files.size, MAX_UNCONFIRMED_DELETES + 2);
  await t.sync({ confirmDeletes: async () => false });
  assert.equal(t.laptop.files.size, MAX_UNCONFIRMED_DELETES + 2);
  await t.sync({ confirmDeletes: async () => true });
  assert.deepEqual(t.laptop.snapshot(), { "keep.md": "k" });
});

test("a note changed during sync is not overwritten", async () => {
  const t = await paired({ "a.md": "v0" });
  t.laptop.put("a.md", "from laptop");
  t.phone.beforeWrite = (path) => {
    t.phone.beforeWrite = undefined;
    t.phone.put(path, "typed during sync");
  };
  const report = await t.sync();
  assert.equal(report.retry.length, 1);
  assert.equal(t.phone.get("a.md"), "typed during sync");

  await t.sync();
  const texts = Object.values(t.phone.snapshot()).sort();
  assert.deepEqual(texts, ["from laptop", "typed during sync"]);
});

test("unsupported names are reported and never treated as deletes", async () => {
  const t = await paired({ "ok.md": "ok" });
  t.laptop.put("Why? .md", "question");
  const report = await t.sync();
  assert.deepEqual(report.skipped, [{ path: "Why? .md", reason: "unsupported-name" }]);
  assert.equal(t.phone.get("Why? .md"), undefined);
  assert.equal(t.laptop.get("Why? .md"), "question");

  // A synced file that becomes unsupported is also left alone.
  t.base.entries.set("Old?.md", { hash: "x" });
  t.laptop.put("Old?.md", "old");
  await t.sync();
  assert.equal(t.laptop.get("Old?.md"), "old");
});

test("names differing only by case are left alone", async () => {
  const t = await paired({ "Notes/a.md": "v0", "keep.md": "k" });
  t.phone.del("Notes/a.md");
  t.phone.put("notes/a.md", "v0");
  const report = await t.sync();
  assert.deepEqual(report.skipped.map((s) => s.reason), ["case-collision", "case-collision"]);
  assert.equal(t.laptop.get("Notes/a.md"), "v0");
  assert.equal(t.phone.get("notes/a.md"), "v0");
});

test("hidden folders never sync", async () => {
  const t = await paired({ "a.md": "a" });
  t.laptop.put(".obsidian/workspace.json", "{}");
  t.phone.put(".trash/old.md", "x");
  await t.sync();
  assert.equal(t.phone.get(".obsidian/workspace.json"), undefined);
  assert.equal(t.laptop.get(".trash/old.md"), undefined);
});

test("binary files are copied byte for byte", async () => {
  const t = await paired();
  const bytes = new Uint8Array([0, 255, 254, 13, 10, 0]);
  t.phone.files.set("image.png", bytes);
  await t.sync();
  assert.deepEqual(t.laptop.files.get("image.png"), bytes);
});

test("a second device learns about edits and deletes", async () => {
  const { main, clients: [phone, tablet] } = network("phone", "tablet");
  main.put("a.md", "v0");
  main.put("b.md", "b");
  await phone.sync();
  await tablet.sync();
  phone.device.put("a.md", "from phone");
  phone.device.del("b.md");
  await phone.sync();
  await tablet.sync();
  assert.deepEqual(tablet.device.snapshot(), { "a.md": "from phone" });
  assert.deepEqual(main.snapshot(), { "a.md": "from phone" });
});

test("conflict copy names stay valid and recognisable", async () => {
  const name = conflictPath(`folder/${"é".repeat(200)}.excalidraw.md`, "Vish's <phone>", "abcdef0123");
  assert.ok(isConflictPath(name));
  assert.ok(name.endsWith("(conflict Vishs phone abcdef01).excalidraw.md"));
  assert.ok(encode(name.split("/")[1]).length <= 255);
});

test("retries come soon at first, then at most every five minutes", () => {
  assert.deepEqual([0, 1, 2, 3].map(retryDelay), [4000, 8000, 16000, 32000]);
  assert.equal(retryDelay(7), 300000);
  assert.equal(retryDelay(5000), 300000);
});
