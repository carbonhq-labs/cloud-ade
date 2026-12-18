import { once } from "node:events";
import assert from "node:assert/strict";
import { fixturePolar } from "./fixture-polar.mjs";
import { service } from "./service.mjs";
import { secret } from "./store.mjs";

const app = await service({ url: "http://127.0.0.1:4719", origins: ["tauri://localhost"], file: ":memory:",
  authSecret: secret(), polar: fixturePolar(""), driver: {} });
app.server.listen(0, "127.0.0.1");
await once(app.server, "listening");
const endpoint = "http://127.0.0.1:" + app.server.address().port;
async function account(name) {
  let token;
  const call = async (path, data) => {
    const response = await fetch(endpoint + "/" + path, { method: "POST",
      headers: { "content-type": "application/json", origin: "tauri://localhost", authorization: "Bearer " + token },
      body: JSON.stringify(data) });
    assert.equal(response.status, 200);
    token ??= response.headers.get("set-auth-token");
    return response.json();
  };
  const { user } = await call("api/auth/sign-up/email", { email: name + "@example.test", name, password: secret() });
  return { call, member: user.id, token, handle: (await call("overview", {})).boardHandle };
}
const owner = await account("owner");
const member = await account("member");
const { id: workspace } = await owner.call("workspace", { name: "Team" });
const { url } = await owner.call("checkout", { workspace, plan: "plus" });
assert.equal((await fetch(endpoint + url, { method: "POST" })).status, 200);
const { code } = await owner.call("invite", { workspace });
await member.call("join", { code });
process.stdout.write(JSON.stringify({ endpoint, workspace, owner, member }) + "\n");
process.stdin.resume();
await once(process.stdin, "end");
await app.close();
