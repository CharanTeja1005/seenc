// A rename or move to a place that does not sync must not remove the other copy.
import assert from "node:assert/strict";
import { test } from "node:test";
import { paired } from "./fakes.ts";

const start = () => paired({ "a.md": "important", "keep.md": "k" });

function move(device: { get(p: string): string | undefined; put(p: string, t: string): void; del(p: string): void }, from: string, to: string) {
  device.put(to, device.get(from)!);
  device.del(from);
}

for (const [mover, other] of [["laptop", "phone"], ["phone", "laptop"]] as const) {
  test(`${mover} renames to a skipped name: the ${other} keeps its copy`, async () => {
    const t = await start();
    move(t[mover], "a.md", "why?.md");
    await t.sync();
    const report = await t.sync();
    assert.equal(t[other].get("a.md"), "important");
    assert.equal(t[mover].get("why?.md"), "important");
    assert.deepEqual(report.deleted, []);
    assert.deepEqual(report.kept, [{ path: "a.md", movedTo: "why?.md" }]);
  });
}

test("renaming it again to a supported name finishes the rename", async () => {
  const t = await start();
  move(t.laptop, "a.md", "why?.md");
  await t.sync();
  move(t.laptop, "why?.md", "why.md");
  const report = await t.sync();
  const files = { "keep.md": "k", "why.md": "important" };
  assert.deepEqual(t.phone.snapshot(), files);
  assert.deepEqual(t.laptop.snapshot(), files);
  assert.deepEqual(report.kept, []);
});

test("an ordinary delete still goes through beside an unrelated skipped file", async () => {
  const t = await start();
  t.laptop.put("other?.md", "something else");
  t.laptop.del("a.md");
  const report = await t.sync();
  assert.equal(t.phone.get("a.md"), undefined);
  assert.deepEqual(report.deleted, ["a.md"]);
});

test("an empty file is not treated as moved just because another one is empty", async () => {
  const t = await paired({ "empty.md": "", "keep.md": "k" });
  t.laptop.put("blank?.md", "");
  t.laptop.del("empty.md");
  await t.sync();
  assert.equal(t.phone.get("empty.md"), undefined);
});

test("moving a whole folder to a skipped name asks nothing and deletes nothing", async () => {
  const files: Record<string, string> = { "keep.md": "k" };
  for (let i = 0; i < 15; i++) files[`Topic/${i}.md`] = `note ${i}`;
  const t = await paired(files);
  for (let i = 0; i < 15; i++) move(t.laptop, `Topic/${i}.md`, `Topic?/${i}.md`);
  let asked = false;
  const report = await t.sync({ confirmDeletes: async () => (asked = true) });
  assert.equal(asked, false);
  assert.equal(report.kept.length, 15);
  for (let i = 0; i < 15; i++) assert.equal(t.phone.get(`Topic/${i}.md`), `note ${i}`);
});

test("the copy stays kept after the renamed file is edited", async () => {
  const t = await start();
  move(t.laptop, "a.md", "why?.md");
  await t.sync();
  t.laptop.put("why?.md", "important, then edited");
  const report = await t.sync();
  await t.sync();
  assert.equal(t.phone.get("a.md"), "important");
  assert.deepEqual(report.kept, [{ path: "a.md", movedTo: "why?.md" }]);
});

test("it also stays kept if the edited file moves to another skipped name", async () => {
  const t = await start();
  move(t.laptop, "a.md", "why?.md");
  await t.sync();
  t.laptop.put("why?.md", "edited");
  await t.sync();
  move(t.laptop, "why?.md", "how?.md");
  await t.sync();
  assert.equal(t.phone.get("a.md"), "important");
});

test("once the skipped file is deleted, the delete goes through", async () => {
  const t = await start();
  move(t.laptop, "a.md", "why?.md");
  await t.sync();
  t.laptop.del("why?.md");
  await t.sync();
  assert.equal(t.phone.get("a.md"), undefined);
});

test("an edit to the kept copy brings it back under its old name", async () => {
  const t = await start();
  move(t.laptop, "a.md", "why?.md");
  await t.sync();
  t.phone.put("a.md", "phone edit");
  await t.sync();
  assert.equal(t.laptop.get("a.md"), "phone edit");
  assert.equal(t.laptop.get("why?.md"), "important");
  // It is an ordinary synced file again, so deleting it works as usual.
  t.laptop.del("a.md");
  await t.sync();
  assert.equal(t.phone.get("a.md"), undefined);
});

test("renaming back to the old name forgets the move", async () => {
  const t = await start();
  move(t.laptop, "a.md", "why?.md");
  await t.sync();
  move(t.laptop, "why?.md", "a.md");
  await t.sync();
  assert.equal(t.base.entries.get("a.md")?.moved, undefined);
  t.laptop.del("a.md");
  t.laptop.put("why?.md", "an unrelated new file");
  await t.sync();
  assert.equal(t.phone.get("a.md"), undefined);
});
