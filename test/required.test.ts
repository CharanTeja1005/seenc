// The cases sync must get right (see DESIGN.md, "Required tests").
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConflict } from "../src/core/resolve.ts";
import { paired } from "./fakes.ts";

const same = (t: Awaited<ReturnType<typeof paired>>, files: Record<string, string>) => {
  assert.deepEqual(t.laptop.snapshot(), files, "laptop");
  assert.deepEqual(t.phone.snapshot(), files, "phone");
};
// "keep.md" stays throughout, so a deletion never leaves a side empty.
const start = () => paired({ "a.md": "v0", "keep.md": "k" });

test("1. a phone delete reaches the laptop", async () => {
  const t = await start();
  t.phone.del("a.md");
  await t.sync();
  await t.sync();
  same(t, { "keep.md": "k" });
});

test("2. laptop delete + phone edit keeps the edit", async () => {
  const t = await start();
  t.phone.put("a.md", "phone edit");
  t.laptop.del("a.md");
  await t.sync();
  await t.sync();
  same(t, { "a.md": "phone edit", "keep.md": "k" });
});

test("2b. phone delete + laptop edit keeps the edit", async () => {
  const t = await start();
  t.phone.del("a.md");
  t.laptop.put("a.md", "laptop edit");
  await t.sync();
  await t.sync();
  same(t, { "a.md": "laptop edit", "keep.md": "k" });
});

test("3. a new note reusing a deleted name survives", async () => {
  const t = await start();
  t.laptop.del("a.md");
  await t.sync();
  t.phone.put("a.md", "brand new note");
  await t.sync();
  await t.sync();
  same(t, { "a.md": "brand new note", "keep.md": "k" });
});

test("4. both editing a laptop-made note keeps both versions", async () => {
  const t = await start();
  t.phone.put("a.md", "phone edit");
  t.laptop.put("a.md", "laptop edit");
  const report = await t.sync();
  const [{ copy }] = report.conflicts;
  same(t, { "a.md": "laptop edit", "keep.md": "k", [copy]: "phone edit" });
});

test("5. an open conflict makes no extra copies", async () => {
  const t = await start();
  t.phone.put("a.md", "phone edit");
  t.laptop.put("a.md", "laptop edit");
  await t.sync();
  const before = t.phone.snapshot();
  for (let i = 0; i < 9; i++) assert.equal((await t.sync()).conflicts.length, 0);
  same(t, before);
});

for (const [choice, expected] of [
  ["note", { "a.md": "laptop edit" }],
  ["copy", { "a.md": "phone edit" }],
  ["both", { "a.md": "laptop edit", kept: "phone edit" }],
] as const) {
  test(`6. a conflict resolved with "${choice}" stays resolved`, async () => {
    const t = await start();
    t.phone.put("a.md", "phone edit");
    t.laptop.put("a.md", "laptop edit");
    const [{ copy }] = (await t.sync()).conflicts;
    await resolveConflict(t.phone, "a.md", copy, choice);
    await t.sync();
    const again = await t.sync();
    assert.equal(again.conflicts.length, 0);
    const files: Record<string, string> = { "keep.md": "k", "a.md": expected["a.md"] };
    if ("kept" in expected) files[copy.replace("(conflict ", "(kept ")] = expected.kept;
    same(t, files);
  });
}

test("7. every overwrite or delete by sync leaves a recoverable copy", async () => {
  const t = await paired({ "a.md": "old a", "b.md": "old b", "keep.md": "k" });
  t.phone.put("a.md", "new a");
  t.phone.del("b.md");
  await t.sync();
  assert.deepEqual(t.laptop.backups, [
    { path: "b.md", text: "old b" },
    { path: "a.md", text: "old a" },
  ]);
});

test("the syncing device keeps old versions of its own edits and deletes", async () => {
  const t = await paired({ "a.md": "a v1", "b.md": "b v1", "keep.md": "k" });
  t.phone.put("a.md", "a v2");
  t.phone.del("b.md");
  await t.sync();
  assert.deepEqual(t.phone.backups, [
    { path: "b.md", text: "b v1" },
    { path: "a.md", text: "a v1" },
  ]);
});
