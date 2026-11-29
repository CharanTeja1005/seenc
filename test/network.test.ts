// Two fake devices talking over a real local HTTP connection.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { sync } from "../src/core/sync.ts";
import { RemoteVault, mainVersion, pairingStatus, requestPairing, type Send } from "../src/net/client.ts";
import { listen } from "../src/net/http.ts";
import { CHUNK_BYTES, formatCode, isSafePath, parseCode } from "../src/net/protocol.ts";
import { SyncServer, type MainState } from "../src/net/server.ts";
import { FakeBase, FakeDevice } from "./fakes.ts";

// http.ts uses require(), as Obsidian desktop does.
globalThis.require = createRequire(import.meta.url);

const servers: import("node:http").Server[] = [];
after(() => servers.forEach((s) => s.close()));

async function main() {
  const vault = new FakeDevice();
  const state: MainState = { mainId: "MAIN", devices: [] };
  const requests: { id: string; name: string }[] = [];
  const clock = { now: 1_000_000, version: 0 };
  const server = new SyncServer({
    vault,
    state,
    saveState: async () => {},
    onPairRequest: (r) => requests.push(r),
    version: () => clock.version,
    now: () => clock.now,
  });
  const http = await listen(server, "127.0.0.1", 0);
  servers.push(http);
  const { port } = http.address() as { port: number };
  const link = { drop: (_url: string) => false, log: [] as string[] };
  const send: Send = async (request) => {
    link.log.push(request.url);
    if (link.drop(request.url)) throw new Error("connection lost");
    const response = await fetch(`http://127.0.0.1:${port}${request.url}`, {
      method: "POST",
      headers: {
        ...(request.token && { Authorization: `Bearer ${request.token}` }),
        ...(request.session && { "X-Seenc-Session": request.session }),
      },
      body: request.body as Uint8Array<ArrayBuffer> | undefined,
    });
    return { status: response.status, body: new Uint8Array(await response.arrayBuffer()) };
  };
  const code = () => ({ host: "127.0.0.1", port, secret: server.newSecret() });
  return { vault, state, server, requests, clock, send, link, code };
}

async function pairDevice(m: Awaited<ReturnType<typeof main>>, name: string) {
  const requestId = await requestPairing(m.send, m.code(), name);
  await m.server.approve(requestId);
  const status = await pairingStatus(m.send, requestId);
  assert.equal(status.status, "approved");
  const token = (status as { token: string }).token;
  const device = new FakeDevice();
  const base = new FakeBase();
  const run = async () => {
    const remote = await RemoteVault.open(m.send, token);
    try {
      return await sync({ local: device, remote, base, deviceName: name });
    } finally {
      await remote.close().catch(() => {});
    }
  };
  return { requestId, token, device, base, sync: run };
}

test("a pairing code carries the address and secret", () => {
  const code = { host: "100.64.0.1", port: 27183, secret: "ABCD-2345" };
  assert.deepEqual(parseCode(` ${formatCode(code)} `), code);
  assert.throws(() => parseCode("seenc:bad"));
});

test("pairing needs approval and hands out the token once", async () => {
  const m = await main();
  const code = m.code();
  const requestId = await requestPairing(m.send, code, "phone");
  assert.deepEqual(await pairingStatus(m.send, requestId), { status: "waiting" });
  assert.equal(m.state.devices.length, 0);
  await m.server.approve(requestId);
  assert.equal((await pairingStatus(m.send, requestId)).status, "approved");
  assert.equal((await pairingStatus(m.send, requestId)).status, "expired");
  await assert.rejects(requestPairing(m.send, code, "again"), /expired/);
  assert.ok(!JSON.stringify(m.state).includes("token\""), "only a token hash is saved");
});

test("a rejected device gets nothing", async () => {
  const m = await main();
  const requestId = await requestPairing(m.send, m.code(), "stranger");
  m.server.reject(requestId);
  assert.deepEqual(await pairingStatus(m.send, requestId), { status: "rejected" });
  assert.equal(m.state.devices.length, 0);
});

test("pairing codes expire, and wrong guesses cancel them", async () => {
  const m = await main();
  const late = m.code();
  m.clock.now += 10 * 60 * 1000 + 1;
  await assert.rejects(requestPairing(m.send, late, "x"), /expired/);

  const code = m.code();
  for (let i = 0; i < 5; i++) {
    await assert.rejects(requestPairing(m.send, { ...code, secret: "AAAA-AAAA" }, "x"), /Wrong/);
  }
  await assert.rejects(requestPairing(m.send, code, "x"), /expired/);
});

test("without a valid token nothing is served", async () => {
  const m = await main();
  m.vault.put("secret.md", "private");
  await assert.rejects(RemoteVault.open(m.send, "wrong"), /not paired/);
  await assert.rejects(mainVersion(m.send, "wrong"), /not paired/);
  const reply = await m.send({ url: "/v1/read?path=secret.md&offset=0" });
  assert.equal(reply.status, 401);
});

test("removing a device blocks it, including an open session", async () => {
  const m = await main();
  const phone = await pairDevice(m, "phone");
  const tablet = await pairDevice(m, "tablet");
  const open = await RemoteVault.open(m.send, phone.token);
  await m.server.removeDevice(phone.requestId);
  await assert.rejects(open.list(), /not paired/);
  await mainVersion(m.send, tablet.token);
});

test("files sync both ways over the network, including large ones", async () => {
  const m = await main();
  const phone = await pairDevice(m, "phone");
  const big = new Uint8Array(CHUNK_BYTES * 2 + 123).map((_, i) => i % 251);
  const exact = new Uint8Array(CHUNK_BYTES).fill(7);
  m.vault.files.set("big.bin", big);
  m.vault.put("Folder/Ünï code & 100% #1.md", "from laptop");
  phone.device.files.set("exact.bin", exact);
  phone.device.put("empty.md", "");
  const report = await phone.sync();
  assert.deepEqual(report.retry, []);
  assert.deepEqual(phone.device.snapshot(), m.vault.snapshot());
  assert.deepEqual(phone.device.files.get("big.bin"), big);
  assert.deepEqual(m.vault.files.get("exact.bin"), exact);

  phone.device.put("empty.md", "now with text");
  m.vault.del("big.bin");
  await phone.sync();
  assert.deepEqual(phone.device.snapshot(), m.vault.snapshot());
  assert.ok(m.vault.backups.some((b) => b.path === "empty.md"), "the main backs up");
  assert.ok(phone.device.backups.some((b) => b.path === "big.bin"));
});

test("a dropped connection leaves no partial file, and the next sync finishes", async () => {
  const m = await main();
  const phone = await pairDevice(m, "phone");
  m.vault.put("a.md", "a");
  await phone.sync();
  const big = new Uint8Array(CHUNK_BYTES * 3).fill(1);
  m.vault.files.set("down.bin", big);
  phone.device.files.set("up.bin", big);
  m.link.drop = (url) => url.includes(`offset=${CHUNK_BYTES * 2}`);
  const report = await phone.sync();
  assert.equal(report.retry.length, 2);
  assert.equal(phone.device.files.get("down.bin"), undefined);
  assert.equal(m.vault.files.get("up.bin"), undefined);

  m.link.drop = () => false;
  await phone.sync();
  assert.deepEqual(phone.device.files.get("down.bin"), big);
  assert.deepEqual(m.vault.files.get("up.bin"), big);
});

test("a note changed on the main during sync is not overwritten", async () => {
  const m = await main();
  const phone = await pairDevice(m, "phone");
  m.vault.put("a.md", "v0");
  await phone.sync();
  phone.device.put("a.md", "phone edit");
  m.vault.beforeWrite = () => {
    m.vault.beforeWrite = undefined;
    m.vault.put("a.md", "typed on laptop");
  };
  const report = await phone.sync();
  assert.equal(report.retry.length, 1);
  assert.equal(m.vault.get("a.md"), "typed on laptop");
});

test("only one device syncs at a time, and idle sessions expire", async () => {
  const m = await main();
  const phone = await pairDevice(m, "phone");
  const tablet = await pairDevice(m, "tablet");
  const stuck = await RemoteVault.open(m.send, phone.token);
  await assert.rejects(RemoteVault.open(m.send, tablet.token), /another device/);
  m.clock.now += 61 * 1000;
  await RemoteVault.open(m.send, tablet.token);
  await assert.rejects(stuck.list(), /session ended/);
});

test("paths cannot escape the notes or reach hidden folders", async () => {
  for (const bad of ["../x.md", "a/../../x", "/etc/passwd", ".obsidian/app.json", "a//b", "a\\..\\b", ""]) {
    assert.equal(isSafePath(bad), false, bad);
  }
  const m = await main();
  const phone = await pairDevice(m, "phone");
  const remote = await RemoteVault.open(m.send, phone.token);
  m.vault.put(".obsidian/plugins/seenc/data.json", "tokens");
  await assert.rejects(remote.read(".obsidian/plugins/seenc/data.json"), /Unsafe/);
  await assert.rejects(remote.write("../outside.md", new Uint8Array(1), null), /Unsafe/);
});
