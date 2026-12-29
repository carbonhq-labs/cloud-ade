import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { connect, createServer as tcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { boatLinks, guestLink, hostedAddress } from "./boatLink.mjs";

async function freePort() {
  const server = tcp().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function machine(t, options) {
  const HOME = await mkdtemp(join(tmpdir(), "carbon-link-"));
  const gatewayPort = await freePort(), port = await freePort();
  const guests = [], keys = [];
  t.after(async () => {
    for (const guest of guests) guest.kill();
    await rm(HOME, { recursive: true, force: true });
  });
  async function boat(op, vm, ...args) {
    assert.equal(vm, "bx_test");
    assert.equal(op, "exec");
    assert.deepEqual(args.slice(0, 5), ["--detach", "--", "python3", "-I", "-c"]);
    assert.equal(args[5], guestLink);
    assert.deepEqual(args.slice(6), ["7412", String(port)]);
    assert(!args.some(arg => keys.includes(arg)));
    const guest = spawn("python3", ["-I", "-c", guestLink, String(gatewayPort), String(port)],
      { env: { HOME, PATH: process.env.PATH }, stdio: ["ignore", "inherit", "inherit"] });
    guests.push(guest);
  }
  const open = boatLinks(boat, async (vm, file, key) => {
    assert.equal(file, ".carbon-link");
    keys.push(key);
    await writeFile(join(HOME, file), key, { mode: 0o600 });
  }, { address: async () => ({ host: "127.0.0.1:" + port, token: "token" }), port, scheme: "ws", ...options });
  return { open, gatewayPort, port, guests, keys };
}

async function listen(t, handler) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  return server.address().port;
}

function raw(port, path, headers) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers: { connection: "Upgrade", upgrade: "websocket",
      "sec-websocket-version": "13", "sec-websocket-key": randomBytes(16).toString("base64"), ...headers }, agent: false });
    req.on("response", res => { res.resume(); resolve(res.statusCode); });
    req.on("upgrade", (res, socket) => { socket.destroy(); resolve(res.statusCode); });
    req.on("error", reject);
    req.end();
  });
}

void describe("the link to a machine", { concurrency: true }, () => {
test("the machine reaches the worker's gateway, with bodies intact both ways", { timeout: 30000 }, async t => {
  const m = await machine(t);
  const answer = randomBytes(9 * 1024 * 1024);
  const gateway = await listen(t, async (req, res) => {
    let size = 0;
    for await (const part of req) size += part.length;
    res.writeHead(200, { size }).end(req.url === "/large" ? answer : req.url);
  });
  const child = await m.open("bx_test", 7412, gateway, true);
  assert.equal(child.exitCode, null);
  const get = async (path, options) => {
    const response = await fetch(`http://127.0.0.1:${m.gatewayPort}${path}`, options);
    return [Number(response.headers.get("size")), Buffer.from(await response.arrayBuffer())];
  };
  assert.equal((await get("/health"))[1].toString(), "/health");
  const [size, body] = await get("/large", { method: "POST", body: randomBytes(5 * 1024 * 1024) });
  assert.equal(size, 5 * 1024 * 1024);
  assert(body.equals(answer));
  const many = await Promise.all(Array.from({ length: 16 }, (_, i) =>
    get("/" + i, { headers: { connection: "close" } })));
  assert.deepEqual(many.map(([, b]) => b.toString()), many.map((_, i) => "/" + i));
  let exited = 0;
  child.once("exit", () => exited++);
  assert(child.kill());
  assert.equal(child.kill(), false);
  assert.equal(exited, 1);
});

test("the worker reaches a port on the machine, and a closed port fails without ending the link", { timeout: 30000 }, async t => {
  const m = await machine(t);
  const service = await listen(t, (req, res) => res.end(req.headers.host + req.url));
  const back = await m.open("bx_test", 7412, 9, true);
  const local = await freePort();
  const child = await m.open("bx_test", service, local);
  assert.equal(await (await fetch(`http://127.0.0.1:${local}/hello`)).text(), `127.0.0.1:${local}/hello`);
  const closed = await freePort();
  const missing = await m.open("bx_test", await freePort(), closed);
  await assert.rejects(fetch(`http://127.0.0.1:${closed}/`));
  assert.equal(missing.exitCode, null);
  assert.equal(await (await fetch(`http://127.0.0.1:${local}/again`)).text(), `127.0.0.1:${local}/again`);
  child.kill();
  await assert.rejects(fetch(`http://127.0.0.1:${local}/`));
  for (const c of [back, missing]) c.kill();
});

test("only the current worker can hold the machine's gateway", { timeout: 30000 }, async t => {
  const m = await machine(t);
  const first = await listen(t, (_, res) => res.end("first"));
  const second = await listen(t, (_, res) => res.end("second"));
  const ask = async () => (await fetch(`http://127.0.0.1:${m.gatewayPort}/`, { headers: { connection: "close" } })).text();
  const old = await m.open("bx_test", 7412, first, true);
  assert.equal(await ask(), "first");
  assert.equal(await raw(m.port, "/from", {}), 403);
  assert.equal(await raw(m.port, "/from", { "x-carbon-link": "wrong" }), 403);
  assert.equal(await raw(m.port, "/to/99999", { "x-carbon-link": m.keys[0] }), 502);
  assert.equal(await raw(m.port, "/other", { "x-carbon-link": m.keys[0] }), 400);
  const next = await m.open("bx_test", 7412, second, true);
  for (let i = 0; i < 6; i++) assert.equal(await ask(), "second");
  assert.equal(await raw(m.port, "/from", { "x-carbon-link": m.keys[0] }), 403);
  old.kill();
  assert.equal(await ask(), "second");
  next.kill();
});

test("a machine that never answers fails, and one that stops answering ends the link", { timeout: 30000 }, async t => {
  const silent = boatLinks(async () => {}, async () => {},
    { address: async () => ({ host: "127.0.0.1:" + await freePort(), token: "token" }), scheme: "ws", patience: 300 });
  await assert.rejects(silent("bx_test", 7412, 9, true), { status: 502 });
  const m = await machine(t, { patience: 1000 });
  const child = await m.open("bx_test", 7412, 9, true);
  const exit = once(child, "exit");
  m.guests[0].kill();
  assert.deepEqual(await exit, [1]);
});

test("a connection with no worker behind it is closed", { timeout: 30000 }, async t => {
  const m = await machine(t);
  const child = await m.open("bx_test", 7412, 9, true);
  child.kill();
  await wait(200);
  const socket = connect(m.gatewayPort, "127.0.0.1");
  await once(socket, "close");
});

test("only a private Boat address for the asked port is used", async () => {
  const asked = [];
  const host = answer => hostedAddress(async (...args) => { asked.push(args); return answer; }, "bx_test", 7317);
  assert.deepEqual(await host('{"url":"https://calm-owl-7317.on.boat.dev?_token=abcdefgh1234"}'),
    { host: "calm-owl-7317.on.boat.dev", token: "abcdefgh1234" });
  assert.deepEqual(asked[0], ["host", "bx_test", "7317", "--private", "--localhost", "--json"]);
  for (const url of ["https://calm-owl-7317.on.boat.dev", "https://calm-owl-3000.on.boat.dev?_token=abcdefgh1234",
    "https://calm-owl-7317.on.boat.dev.example.test?_token=abcdefgh1234", ""]) {
    await assert.rejects(host(JSON.stringify({ url })), { status: 502 });
  }
});
});
