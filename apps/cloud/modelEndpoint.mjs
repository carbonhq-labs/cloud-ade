import dns from "node:dns";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import { field, Refusal, requireThat } from "./plans.mjs";

const providers = new Set(["opencode", "glm", "ollama", "kimi", "morph", "anthropic", "openai", "openrouter",
  "google", "xai", "baseten", "vercel", "nvidia", "fireworks", "bedrock", "meta", "cloudflare", "neon", "ramp",
  "together", "deepinfra", "custom"]);
const forbidden = /^(?:host|authorization|connection|cookie|set-cookie|transfer-encoding|content-.*|upgrade|expect|te|trailer|proxy-.*|forwarded|via|range|accept.*|sec-.*|origin|referer|user-agent|anthropic-version|x-(?:api-key|forwarded-.*|real-ip|http-method.*|original-.*|rewrite-.*))$/i;
const validId = id => typeof id === "string" && /^[a-zA-Z0-9._:/@+-]{1,256}$/.test(id);
const failed = "Couldn’t reach the model provider. Check the endpoint and try again.";

export function validateEndpoint(draft) {
  requireThat(providers.has(draft?.provider), "Choose a provider.");
  const name = field(draft.name, "connection name");
  const base = field(draft.baseUrl, "base URL", 1024);
  const url = URL.parse(base);
  requireThat(url?.protocol === "https:" && !url.username && !url.password && !/[?#\\\s]/.test(base) &&
    !isIP(url.hostname) && url.hostname.length <= 253 && /^(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}$/.test(url.hostname) &&
    !/\.(?:localhost|local|internal|home|lan|arpa|onion)$/.test(url.hostname),
  "Use a public HTTPS base URL without credentials, query parameters or fragments.");
  const apiKey = field(draft.apiKey, "API key", 8192);
  requireThat(/^[!-~]+$/.test(apiKey), "Check the API key.");
  requireThat(Array.isArray(draft.headers) && draft.headers.length <= 16, "Use up to 16 headers.");
  const names = new Set();
  const headers = draft.headers.map(header => {
    const name = field(header?.name, "header name", 80).toLowerCase();
    const value = field(header?.value, "header value", 2048);
    requireThat(/^[a-z][a-z0-9-]*$/.test(name) && !forbidden.test(name) && !names.has(name) &&
      /^[ -~]+$/.test(value), "Check the header name and value.");
    names.add(name);
    return { name, value };
  });
  requireThat(Array.isArray(draft.models) && draft.models.length <= 2048 && draft.models.every(validId),
    "Check the model IDs.");
  return { name, provider: draft.provider, baseUrl: url.href.replace(/\/+$/, ""), apiKey, headers,
    models: [...new Set(draft.models)] };
}

const reserved = new BlockList();
for (const subnet of ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
  "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.31.196.0/24", "192.52.193.0/24", "192.88.99.0/24",
  "192.168.0.0/16", "192.175.48.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3",
  "168.63.129.16/32", "2001::/23", "2001:db8::/32", "2002::/16", "2620:4f:8000::/48", "3fff::/20"]) {
  const [address, bits] = subnet.split("/");
  reserved.addSubnet(address, Number(bits), isIP(address) === 6 ? "ipv6" : "ipv4");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

function allowed({ address, family }) {
  if (isIP(address) !== family) return false;
  return family === 4 ? !reserved.check(address)
    : family === 6 && globalV6.check(address, "ipv6") && !reserved.check(address, "ipv6");
}

// Resolve inside the socket lookup so the exact address checked is the one TLS connects to.
function lookup(host, options, done) {
  dns.lookup(host, { all: true, order: "ipv4first" }, (error, records) => {
    if (error || !records?.length || !records.every(allowed)) return done(new Error(failed));
    if (options.all) return done(null, records);
    done(null, records[0].address, records[0].family);
  });
}

function send(connection, path, signal, body) {
  const { baseUrl, apiKey, provider } = connection;
  const headers = Object.fromEntries(connection.headers.map(({ name, value }) => [name, value]));
  if (provider === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
    headers["x-api-key"] = apiKey;
  } else headers.authorization = "Bearer " + apiKey;
  if (body) headers["content-type"] = "application/json";
  return new Promise((resolve, reject) => {
    const req = https.request(baseUrl + path, { method: body ? "POST" : "GET",
      agent: false, lookup, headers, signal }, resolve);
    req.once("error", reject);
    req.once("upgrade", (_, socket) => { socket.destroy(); reject(new Error(failed)); });
    req.end(body);
  }).catch(() => { throw new Refusal(502, failed); });
}

export async function checkEndpoint(draft) {
  const connection = validateEndpoint(draft);
  const res = await send(connection, "/models", AbortSignal.timeout(10000));
  try {
    requireThat(res.statusCode !== 401 && res.statusCode !== 403, "The provider rejected the key. Check its permissions.");
    requireThat(res.statusCode === 200, "The provider couldn’t list models. Check the base URL.");
    const chunks = [];
    let size = 0;
    for await (const chunk of res) {
      size += chunk.length;
      requireThat(size <= 4 * 1024 * 1024, "The model list is too large.");
      chunks.push(chunk);
    }
    const result = JSON.parse(Buffer.concat(chunks).toString());
    const rows = result?.data ?? result?.models ?? result;
    requireThat(Array.isArray(rows), "The endpoint didn’t return a model list.");
    const ids = rows.map(row => typeof row === "string" ? row : row?.id ?? row?.name).filter(validId);
    return [...new Set(ids)].slice(0, 2048);
  } catch (error) {
    if (error instanceof Refusal) throw error;
    throw new Refusal(502, "Couldn’t read the provider’s model list.");
  } finally { res.destroy(); }
}

export async function runEndpoint(draft, payload, signal, requestPath) {
  const connection = validateEndpoint(draft);
  requireThat(connection.models.includes(payload?.model), "This model is unavailable.", 403);
  const paths = connection.provider === "openai" ? ["/responses", "/responses/compact"]
    : connection.provider === "anthropic" ? ["/messages", "/messages/count_tokens"] : ["/chat/completions"];
  const path = requestPath === undefined ? paths[0] : paths.find(p => requestPath === p || requestPath === "/v1" + p);
  requireThat(path, "Unsupported model request.", 403);
  const timeout = AbortSignal.timeout(300000);
  const res = await send(connection, path, signal ? AbortSignal.any([signal, timeout]) : timeout,
    JSON.stringify(path === "/responses" ? { ...payload, store: false } : payload));
  if (res.statusCode !== 200) {
    res.destroy();
    return new Response(null, { status: res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 502 });
  }
  const type = res.headers["content-type"]?.split(";")[0].trim();
  if (type !== "application/json" && type !== "text/event-stream") {
    res.destroy();
    throw new Refusal(502, "Unexpected response from the model provider.");
  }
  return new Response(Readable.toWeb(res), { headers: { "content-type": type } });
}
