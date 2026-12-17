import test from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns";
import https from "node:https";
import { EventEmitter } from "node:events";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { checkEndpoint, runEndpoint, validateEndpoint } from "./modelEndpoint.mjs";
import { Refusal } from "./plans.mjs";

const draft = { name: "Team", provider: "custom", baseUrl: "https://models.example.com/v1/",
  apiKey: "test-key", headers: [{ name: "X-Team", value: "test-header" }], models: ["foo/bar"] };

function mockProvider(t, replies = []) {
  const calls = [];
  const addresses = ["8.8.8.8"];
  t.mock.method(dns, "lookup", (host, options, done) => {
    assert.equal(host, "models.example.com");
    assert.equal(options.all, true);
    done(null, addresses.map(address => ({ address, family: isIP(address) })));
  });
  t.mock.method(https, "request", (url, options, resolve) => {
    assert.equal(options.agent, false);
    assert.ok(options.signal instanceof AbortSignal);
    const req = new EventEmitter();
    req.end = body => options.lookup(new URL(url).hostname, {}, (error, address) => {
      if (error) return req.emit("error", error);
      calls.push({ address, url, method: options.method, headers: options.headers, body: body && JSON.parse(body) });
      const { status = 200, text = "{}", type = "application/json" } = replies.shift() ?? {};
      const response = Readable.from([Buffer.from(text)], { objectMode: false });
      response.headers = { "content-type": type, "set-cookie": "secret", location: "https://other.example.com/" };
      response.statusCode = status;
      resolve(response);
    });
    return req;
  });
  return { calls, addresses };
}

test("restricts custom endpoints, headers and model IDs before key validation", () => {
  for (const baseUrl of ["http://models.example.com", "https://user:password@models.example.com", "https://localhost",
    "https://[::1]", "https://0x7f000001", "https://0177.1", "https://server.local", "https://server.internal",
    "https://models.example.com/v1?key=value", "https://models.example.com/#fragment"]) {
    assert.throws(() => validateEndpoint({ ...draft, baseUrl }), Refusal);
  }
  for (const name of ["Host", "AUTHORIZATION", "X-Api-Key", "x-forwarded-host", "x-real-IP",
    "Transfer-Encoding", "Content-Length", "Connection", "Cookie", "bad:name", "x-team"]) {
    assert.throws(() => validateEndpoint({ ...draft, headers: [...draft.headers, { name, value: "bad" }] }), Refusal);
  }
  for (const extra of [{ headers: [null] }, { headers: [{ name: "x", value: "bad\r\nHost: other" }] },
    { models: ["a\nb"] }, { apiKey: "key\nfoo" }, { provider: "__proto__" }]) {
    assert.throws(() => validateEndpoint({ ...draft, ...extra }), Refusal);
  }
  assert.equal(validateEndpoint(draft).baseUrl, "https://models.example.com/v1");
});

test("validates every resolved address on every new request and rejects mixed DNS records", async t => {
  const { calls, addresses } = mockProvider(t, [{ text: '{"models":[]}' }]);
  addresses.push("2606:4700:4700::1111");
  await checkEndpoint(draft);
  for (const address of ["127.0.0.1", "10.0.2.7", "169.254.169.254", "100.100.100.200", "0.0.0.0",
    "192.168.3.2", "168.63.129.16", "172.20.1.1", "224.1.1.1", "::ffff:127.0.0.1", "fe80::ace",
    "fc00::1", "::", "::1", "2001:db8::1", "64:ff9b::a00:1", "2002:7f00:1::1"]) {
    addresses.push(address);
    await assert.rejects(checkEndpoint(draft), Refusal);
    addresses.pop();
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].address, "8.8.8.8");
});

test("discovers distinct model IDs and uses provider-specific credentials", async t => {
  const { calls } = mockProvider(t, [
    { text: '{"data":[{"id":"one"},{"id":"one"},{"id":"two:free"},{"id":"invalid id"}]}' },
    { text: '{"models":[{"name":"foo/bar"}]}' },
  ]);
  assert.deepEqual(await checkEndpoint({ ...draft, provider: "anthropic" }), ["one", "two:free"]);
  assert.deepEqual(await checkEndpoint(draft), ["foo/bar"]);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].url, "https://models.example.com/v1/models");
  assert.deepEqual(calls[0].headers, { "x-team": "test-header", "x-api-key": "test-key", "anthropic-version": "2023-06-01" });
  assert.equal(calls[1].headers.authorization, "Bearer test-key");
});

test("refuses redirects, bad keys, malformed and oversized model lists without echoing provider contents", async t => {
  const { calls } = mockProvider(t, [{ status: 302 }, { status: 401, text: draft.apiKey },
    { text: draft.apiKey }, { text: JSON.stringify({ message: draft.apiKey }) }, { text: " ".repeat(4194305) + "[]" }]);
  for (let i = 0; i < 5; i++) {
    await assert.rejects(checkEndpoint(draft), error => error instanceof Refusal && !error.message.includes(draft.apiKey));
  }
  assert.equal(calls.length, 5);
});

test("restricts inference to selected models and forwards native requests and streaming bodies", async t => {
  const { calls } = mockProvider(t, [{ type: "text/event-stream; charset=utf-8", text: "data: test\n\n" },
    {}, {}, { status: 429, text: draft.apiKey }, { status: 307 }]);
  const payload = { model: "foo/bar", stream: true };
  await assert.rejects(runEndpoint(draft, { model: "unknown" }), Refusal);
  const answer = await runEndpoint(draft, payload);
  assert.equal(answer.headers.get("content-type"), "text/event-stream");
  assert.equal(answer.headers.has("set-cookie"), false);
  assert.equal(await answer.text(), "data: test\n\n");
  await (await runEndpoint({ ...draft, provider: "anthropic" }, payload)).text();
  await (await runEndpoint({ ...draft, provider: "openai" }, payload)).text();
  assert.deepEqual(calls.map(c => c.url), ["chat/completions", "messages", "responses"].map(p => draft.baseUrl + p));
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[2].body, { ...payload, store: false });
  const limited = await runEndpoint(draft, payload);
  assert.equal(limited.status, 429);
  assert.equal(await limited.text(), "");
  assert.equal((await runEndpoint(draft, payload)).status, 502);
});

test("allows only native token count and compaction operations on their respective providers", async t => {
  const { calls } = mockProvider(t);
  const payload = { model: "foo/bar" };
  const send = (provider, path) => runEndpoint({ ...draft, provider }, payload, undefined, path);
  await (await send("anthropic", "/v1/messages/count_tokens")).text();
  await (await send("openai", "/responses/compact")).text();
  await assert.rejects(send("anthropic", "/responses/compact"), Refusal);
  await assert.rejects(send("custom", "/messages/count_tokens"), Refusal);
  await assert.rejects(send("openai", "/responses/../files"), Refusal);
  assert.deepEqual(calls.map(c => c.url), ["messages/count_tokens", "responses/compact"].map(p => draft.baseUrl + p));
  assert.deepEqual(calls[1].body, payload);
});
