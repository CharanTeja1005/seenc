// Random edits on three devices, with random mid-sync failures.
import assert from "node:assert/strict";
import { test } from "node:test";
import { network } from "./fakes.ts";

const RUNS = 400;
const STEPS = 60;
const PATHS = ["a.md", "b.md", "folder/c.md", "d.bin"];

function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function run(seed: number, allowDeletes: boolean) {
  const random = seeded(seed);
  const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];
  const { main, clients, faults } = network("phone", "tablet");
  const devices = [main, ...clients.map((c) => c.device)];
  // A file nobody touches, so deletes never leave a side empty.
  main.put("keep.md", "keep");
  const written: string[] = [];
  let token = 0;
  let failureRate = 0.08;
  faults.shouldFail = () => random() < failureRate;

  for (let step = 0; step < STEPS; step++) {
    const roll = random();
    const device = pick(devices);
    const path = pick(PATHS);
    if (roll < 0.4) {
      // Add one unique line at a random place, keeping every existing line.
      const line = `token-${seed}-${token++};`;
      const lines = device.get(path)?.split("\n") ?? [];
      lines.splice(Math.floor(random() * (lines.length + 1)), 0, line);
      device.put(path, lines.join("\n"));
      written.push(line);
    } else if (roll < 0.5 && allowDeletes) {
      device.del(path);
    } else {
      // A device that has synced must not be empty; the guard covers that case.
      await pick(clients).sync().catch((e) => assert.fail(e));
    }
  }

  failureRate = 0;
  for (let round = 0; round < 2; round++) for (const c of clients) await c.sync();

  for (const c of clients) {
    assert.deepEqual(c.device.snapshot(), main.snapshot(), `seed ${seed}: ${c.name} differs`);
    const idle = await c.sync();
    const work = [idle.copied, idle.deleted, idle.merged, idle.conflicts, idle.retry];
    assert.deepEqual(work.flat(), [], `seed ${seed}: sync did not settle`);
  }
  return { written, main };
}

test(`${RUNS} runs without user deletes: no typed line is ever lost`, async () => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const { written, main } = await run(seed, false);
    const all = Object.values(main.snapshot()).join("\n");
    for (const line of written) assert.ok(all.includes(line), `seed ${seed}: lost ${line}`);
  }
});

test(`${RUNS} runs with deletes: all devices end up identical`, async () => {
  for (let seed = 1; seed <= RUNS; seed++) await run(seed, true);
});
