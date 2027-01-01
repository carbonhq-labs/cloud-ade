const uuid = "[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}";
const piece = new RegExp(`^/${uuid}/${uuid}/(0|[1-9]\\d{0,2})$`);
const workspace = new RegExp(`^/${uuid}$`);
const reply = (status, body = null) => new Response(body, { status, headers: { "cache-control": "no-store" } });

/** The private bucket, for the API container alone. `spaceFiles.mjs` is the other half. */
export async function workspaceFiles(request, { ROLE, FILES }) {
  const url = new URL(request.url);
  const { pathname: path } = url;
  const { method } = request;
  if (ROLE !== "boat-api" || !FILES || url.origin !== "http://carbon-files.invalid" || url.search) return reply(403);
  const key = path.slice(1);
  if (method === "GET" && path === "/") {
    const found = [];
    let cursor;
    do {
      const page = await FILES.list({ delimiter: "/", cursor });
      found.push(...page.delimitedPrefixes.map(prefix => prefix.slice(0, -1)));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return Response.json(found, { headers: { "cache-control": "no-store" } });
  }
  if (method === "DELETE" && workspace.test(path)) {
    while (true) {
      const { objects } = await FILES.list({ prefix: key + "/" });
      if (!objects.length) return reply(204);
      await FILES.delete(objects.map(object => object.key));
    }
  }
  if (!piece.test(path)) return reply(403);
  if (method === "PUT") {
    await FILES.put(key, await request.arrayBuffer());
    return reply(204);
  }
  if (method === "DELETE") {
    await FILES.delete(key);
    return reply(204);
  }
  if (method !== "GET") return reply(405);
  const object = await FILES.get(key);
  return object ? reply(200, object.body) : reply(404);
}
