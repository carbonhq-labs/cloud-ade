import { existsSync } from "node:fs";
import { expect, it } from "vitest";

import { appFor, CATEGORIES, findServer, INTEGRATIONS, matchIntegrations, serverFor, SERVICES, serviceOf, withKey } from "@/lib/integrationCatalog";
import type { McpServerEntry, McpSource } from "@/types/events";

const group = (...servers: McpServerEntry[]) => ({ file: "carbon", project: null, servers }) as unknown as McpSource;
const sentry = serviceOf("sentry")!;

it("holds names Carbon's MCP list accepts, each once, over https", () => {
  for (const key of ["id", "label"] as const) {
    expect(new Set(INTEGRATIONS.map(i => i[key])).size).toBe(INTEGRATIONS.length);
  }
  expect(new Set(SERVICES.map(s => s.url)).size).toBe(SERVICES.length);
  for (const { id, url } of SERVICES) {
    expect(id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(new URL(url).protocol).toBe("https:");
  }
  for (const { category } of INTEGRATIONS) expect(CATEGORIES).toContain(category);
});

it("has a logo for every integration but Carbon's own Board", () => {
  const missing = INTEGRATIONS.filter(({ id }) => !existsSync(`src/assets/integrations/${id}.svg`)).map(i => i.id);
  expect(missing).toEqual(["board"]);
});

it("finds a service under whatever name and query the reader gave it", () => {
  const supabase = serviceOf("supabase")!;
  const mine = { ...serverFor(supabase), name: "my-db", url: `${supabase.url}/?project_ref=abc` };
  expect(findServer(group(mine), supabase)).toEqual({ server: mine, foreign: false });
  expect(findServer(group(), supabase)).toEqual({ server: undefined, foreign: false });
  expect(findServer(undefined, supabase)).toEqual({ server: undefined, foreign: false });
});

it("prefers the server Carbon named when two reach one service", () => {
  const own = serverFor(sentry);
  expect(findServer(group({ ...own, name: "other" }, own), sentry).server).toBe(own);
});

it("marks a server that only shares the name as foreign", () => {
  const other = { ...serverFor(sentry), url: "https://sentry.internal.example/mcp" };
  const local: McpServerEntry = { ...serverFor(sentry), transport: "stdio", url: null, command: "sentry-mcp" };
  expect(findServer(group(other), sentry)).toEqual({ server: other, foreign: true });
  expect(findServer(group(local), sentry)).toEqual({ server: local, foreign: true });
});

it("takes a provider's other addresses under the name the note gives", () => {
  const at = (id: string, url: string) => findServer(group({ ...serverFor(serviceOf(id)!), url }), serviceOf(id)!).foreign;
  expect(at("sentry", "https://mcp.sentry.dev/mcp/acme/web")).toBe(false);
  expect(at("pendo", "https://app.eu.pendo.io/mcp/v0/shttp")).toBe(false);
  expect(at("sentry", "https://sentry.dev.example.com/mcp")).toBe(true);
  for (const { id, note } of SERVICES) {
    const named = note?.match(/add a server named (\w+)/)?.[1];
    if (named) expect(named).toBe(id);
  }
});

it("replaces a key and keeps the reader's other headers", () => {
  const render = serviceOf("render")!;
  const mine = { ...serverFor(render), name: "mine", headers: [{ name: "authorization", value: "Bearer old" }, { name: "X-Team", value: "a" }] };
  expect(withKey(mine, serverFor(render, "new"))).toEqual({
    ...mine, headers: [{ name: "X-Team", value: "a" }, { name: "Authorization", value: "Bearer new" }],
  });
});

it("finds an org's own Salesforce address, and nothing else on that host", () => {
  const salesforce = serviceOf("salesforce")!;
  const at = (path: string) => ({ ...serverFor(salesforce), name: "crm", url: `https://api.salesforce.com/platform/${path}` });
  const sandbox = at("mcp/v1/sandbox/platform/sobject-all");
  expect(findServer(group(sandbox), salesforce).server).toBe(sandbox);
  expect(findServer(group(at("mcp/v10/other")), salesforce)).toEqual({ server: undefined, foreign: false });
  for (const { url, connect } of SERVICES) if (connect.how === "app" && connect.base) expect(url.startsWith(connect.base)).toBe(true);
});

it("saves the reader's app, with a secret only where one was given", () => {
  expect(appFor(" id ", " s ")).toEqual({ clientId: "id", clientSecret: "s", callbackPort: 47821 });
  expect(appFor("id", " ")).toEqual({ clientId: "id", callbackPort: 47821 });
});

it("writes each way of connecting", () => {
  expect(serverFor(sentry).headers).toEqual([]);
  expect(serverFor(serviceOf("exa")!).headers).toEqual([]);
  expect(serverFor(serviceOf("render")!, " rnd_1 ").headers).toEqual([{ name: "Authorization", value: "Bearer rnd_1" }]);
  expect(serverFor(serviceOf("pagerduty")!, "k").headers).toEqual([{ name: "Authorization", value: "Token token=k" }]);
  expect(serverFor(serviceOf("slack")!, "MY_TOKEN").headers).toEqual([{ name: "Authorization", value: "Bearer ${MY_TOKEN}" }]);
});

it("searches names, lines and categories", () => {
  const ids = (query: string) => matchIntegrations(INTEGRATIONS, query).map(i => i.id);
  expect(ids("  JIRA ")).toEqual(["atlassian"]);
  expect(ids("websites figma")).toEqual(["figma"]);
  expect(ids("nothing here")).toEqual([]);
  expect(ids("")).toHaveLength(INTEGRATIONS.length);
});
