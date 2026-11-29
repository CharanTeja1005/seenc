// One device stays current while another is offline for a long time.
// Sync never decides by date, so what matters is how much changed meanwhile.
import assert from "node:assert/strict";
import { test } from "node:test";
import { network } from "./fakes.ts";

const NOTE = "one\ntwo\nthree\nfour";

async function weeksApart() {
  const { main: laptop, clients: [current, stale] } = network("tablet", "phone");
  for (const name of ["edited", "deleted", "deleted-but-phone-edits", "phone-only-edit", "different-lines", "same-line"]) {
    laptop.put(`${name}.md`, NOTE);
  }
  for (let i = 0; i < 15; i++) laptop.put(`old-${i}.md`, `old ${i}`);
  await current.sync();
  await stale.sync();

  // 30 rounds of changes that the phone never sees.
  for (let day = 1; day <= 30; day++) {
    laptop.put("edited.md", `${NOTE}\nlaptop day ${day}`);
    current.device.put("daily.md", `tablet day ${day}`);
    await current.sync();
  }
  laptop.del("deleted.md");
  laptop.del("deleted-but-phone-edits.md");
  laptop.put("different-lines.md", "one\ntwo\nthree\nFOUR laptop");
  laptop.put("same-line.md", "ONE laptop\ntwo\nthree\nfour");
  await current.sync();

  // The phone's own offline changes, made on top of its old copies.
  stale.device.put("deleted-but-phone-edits.md", "phone kept working");
  stale.device.put("phone-only-edit.md", "phone edit");
  stale.device.put("different-lines.md", "ONE phone\ntwo\nthree\nfour");
  stale.device.put("same-line.md", "ONE phone\ntwo\nthree\nfour");
  return { laptop, tablet: current, phone: stale };
}

test("a long-offline device catches up without overwriting newer work", async () => {
  const { laptop, tablet, phone } = await weeksApart();
  const report = await phone.sync();
  assert.deepEqual(report.retry, []);
  const get = (name: string) => laptop.get(`${name}.md`);

  assert.equal(get("edited"), `${NOTE}\nlaptop day 30`, "the old copy must not win");
  assert.equal(get("daily"), "tablet day 30");
  assert.equal(get("deleted"), undefined, "an untouched old copy must not come back");
  assert.equal(get("deleted-but-phone-edits"), "phone kept working");
  assert.equal(get("phone-only-edit"), "phone edit");
  assert.equal(get("different-lines"), "ONE phone\ntwo\nthree\nFOUR laptop");
  assert.equal(get("same-line"), "ONE laptop\ntwo\nthree\nfour");
  assert.equal(report.conflicts.length, 1);
  assert.equal(laptop.get(report.conflicts[0].copy), "ONE phone\ntwo\nthree\nfour");
  assert.deepEqual(phone.device.snapshot(), laptop.snapshot());

  await tablet.sync();
  assert.deepEqual(tablet.device.snapshot(), laptop.snapshot());
});

test("many deletes made while offline wait for confirmation", async () => {
  const { laptop, phone } = await weeksApart();
  for (let i = 0; i < 15; i++) laptop.del(`old-${i}.md`);
  const held = await phone.sync();
  assert.equal(held.heldDeletes.length, 16);
  assert.equal(phone.device.get("old-0.md"), "old 0");
  assert.equal(laptop.get("old-0.md"), undefined, "held files are not sent back");
  await phone.sync({ confirmDeletes: async () => true });
  assert.deepEqual(phone.device.snapshot(), laptop.snapshot());
});
