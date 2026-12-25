// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RemoteAccess } from "@/types/events";

import DevicesSettings from "./DevicesSettings";
import ServersSettings from "./ServersSettings";

// Pairing from the Devices page: what each state of Remote access draws, and
// that the code, which carries the token, is only ever here while asked for.
type Handler = (event: { payload: unknown; server: string }) => void;
const server = vi.hoisted(() => ({
  remote: null as unknown,
  qr: null as unknown,
  calls: [] as { cmd: string; args: unknown }[],
  turnOn: null as unknown,
  local: null as unknown,
  handlers: new Map<string, Set<unknown>>(),
}));
vi.mock("@/lib/servers", () => ({ useServers: () => [], useLocalServer: () => server.local }));
vi.mock("@/lib/workspaceCloud", () => ({ localOnlyBuild: true, useCloudAccount: () => ({}), transferScope: () => "scope" }));
vi.mock("@/lib/transport", () => ({
  LOCAL: "local",
  listen: async (event: string, handler: unknown) => {
    const set = server.handlers.get(event) ?? new Set();
    server.handlers.set(event, set.add(handler));
    return () => set.delete(handler);
  },
  invoke: async (cmd: string, args: unknown) => {
    server.calls.push({ cmd, args });
    const answer = cmd === "get_remote_access" ? server.remote : cmd === "remote_access_qr" ? server.qr : cmd === "set_remote_access" ? server.turnOn : null;
    if (typeof answer === "function") return answer();
    return answer;
  },
}));

const OFF: RemoteAccess = { on: false, address: null, error: null };
const STARTING: RemoteAccess = { on: true, address: null, error: null };
const READY: RemoteAccess = { on: true, address: "wss://a.example.com", error: null };
const SVG = "<svg>secret-token</svg>";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name);
const click = (name: string) => act(async () => button(name)!.click());
const said = () => document.querySelector('[role="dialog"]')?.textContent ?? "";
const code = () => document.querySelector('img[alt="Pairing QR code"]');
const count = (cmd: string) => server.calls.filter((c) => c.cmd === cmd).length;
const send = (event: string, payload: unknown, from = "local") =>
  act(async () => server.handlers.get(event)?.forEach((h) => (h as Handler)({ payload, server: from })));
const announce = (payload: RemoteAccess, from?: string) => send("remote_access_changed", payload, from);
const status = () => document.querySelector('[role="dialog"] [role="status"]')!;
/// This machine's server, `connected` or not, as the page would hear of it.
const connection = (state: string, page = <DevicesSettings />) => {
  server.local = { id: "local", on: true, status: state };
  return act(async () => root.render(page));
};

async function open(remote: unknown) {
  server.remote = remote;
  await act(async () => root.render(<DevicesSettings />));
  await click("Pair an iPhone");
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  server.calls.length = 0;
  server.handlers.clear();
  server.qr = SVG;
  server.turnOn = null;
  server.local = null;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("offers pairing beside adding a server, and asks for no code until it is pressed", async () => {
  server.remote = READY;
  await act(async () => root.render(<DevicesSettings />));
  expect(button("Add device")).toBeDefined();
  expect(button("Pair an iPhone")).toBeDefined();
  expect(count("remote_access_qr")).toBe(0);
  await click("Pair an iPhone");
  expect(decodeURIComponent(code()!.getAttribute("src")!)).toContain("secret-token");
});

it("leaves Remote access off until the reader turns it on, then shows the code once the address is ready", async () => {
  await open(OFF);
  expect(said()).toContain("Remote access, which is off");
  expect(count("set_remote_access")).toBe(0);

  await click("Turn on Remote access");
  expect(server.calls).toContainEqual({ cmd: "set_remote_access", args: { on: true } });
  expect(said()).toContain("Starting Remote access");
  await announce(STARTING);
  expect(said()).toContain("Starting Remote access");
  expect(count("remote_access_qr")).toBe(0);

  await announce(READY);
  expect(code()).not.toBeNull();
  expect(said()).toContain("Scan QR code");
});

describe("the code leaves the page", () => {
  it("when pairing closes", async () => {
    await open(READY);
    expect(code()).not.toBeNull();
    await click("Close");
    expect(code()).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain("secret-token");
    expect([...server.handlers.values()].every((set) => set.size === 0)).toBe(true);
  });

  it("when Remote access goes off under it", async () => {
    await open(READY);
    await announce(OFF);
    expect(document.documentElement.outerHTML).not.toContain("secret-token");
    expect(button("Turn on Remote access")).toBeDefined();
  });

  it("and never arrives when the answer lands after closing", async () => {
    let answer!: (svg: string) => void;
    server.qr = () => new Promise<string>((resolve) => (answer = resolve));
    await open(READY);
    await click("Close");
    await act(async () => answer(SVG));
    expect(document.documentElement.outerHTML).not.toContain("secret-token");
  });
});

describe("a failure", () => {
  it("to start says why and starts it again", async () => {
    await open({ on: true, address: null, error: "The relay refused." });
    expect(said()).toContain("The relay refused.");
    await click("Try again");
    expect(server.calls).toContainEqual({ cmd: "set_remote_access", args: { on: true } });
    expect(said()).toContain("Starting Remote access");
  });

  it("to read Remote access is asked again, never answered by turning it on", async () => {
    await open(() => Promise.reject("The server is not running."));
    expect(said()).toContain("The server is not running.");
    server.remote = OFF;
    await click("Try again");
    expect(button("Turn on Remote access")).toBeDefined();
    expect(count("set_remote_access")).toBe(0);
  });

  it("to draw the code asks for it again", async () => {
    server.qr = () => Promise.reject("No code.");
    await open(READY);
    expect(said()).toContain("No code.");
    server.qr = SVG;
    await click("Try again");
    expect(code()).not.toBeNull();
    expect(count("set_remote_access")).toBe(0);
  });
});

describe("a dropped connection", () => {
  it("takes the code away and asks for a fresh one once it is back", async () => {
    await open(READY);
    await connection("disconnected");
    expect(document.documentElement.outerHTML).not.toContain("secret-token");
    expect(said()).toContain("server is lost");
    expect(said()).not.toContain("Scan this code");

    server.qr = "<svg>fresh-token</svg>";
    await connection("connected");
    expect(decodeURIComponent(code()!.getAttribute("src")!)).toContain("fresh-token");
    expect(count("remote_access_qr")).toBe(2);
  });

  it("never shows the old address's code before the server has said again", async () => {
    await open(READY);
    await connection("connecting");
    server.remote = STARTING;
    await connection("connected");
    expect(count("remote_access_qr")).toBe(1);
    expect(said()).toContain("Starting Remote access");
  });

  it("does not leave Starting up when the address arrived meanwhile", async () => {
    await open(STARTING);
    expect(said()).toContain("Starting Remote access");
    server.remote = READY;
    await send("live_state", {});
    expect(code()).not.toBeNull();
  });
});

it("shows the code when turning on reports an error but Remote access comes on anyway", async () => {
  server.turnOn = () => Promise.reject("The connection closed.");
  await open(OFF);
  await click("Turn on Remote access");
  expect(said()).toContain("The connection closed.");
  await announce(READY);
  expect(code()).not.toBeNull();
  expect(said()).not.toContain("The connection closed.");
  await announce({ on: true, address: null, error: "The tunnel stopped." });
  expect(said()).not.toContain("The connection closed.");
});

it("points at the terminal where a standalone server has no code to give", async () => {
  await open(() => Promise.reject("unknown command get_remote_access"));
  expect(said()).toContain("carbon server pair");
  expect(said()).not.toContain("unknown command");
  expect(button("Try again")).toBeUndefined();
  expect(button("Turn on Remote access")).toBeUndefined();
});

it("announces the code through the region that said Starting", async () => {
  await open(STARTING);
  const region = status();
  expect(region.textContent).toContain("Starting Remote access");
  await announce(READY);
  expect(status()).toBe(region);
  expect(region.textContent).toContain("ready to scan");
});

it("hands focus back to Pair when it closes", async () => {
  server.remote = READY;
  await act(async () => root.render(<DevicesSettings />));
  button("Pair an iPhone")!.focus();
  await click("Pair an iPhone");
  expect(document.activeElement).not.toBe(button("Pair an iPhone"));
  await click("Close");
  await act(() => new Promise((resolve) => setTimeout(resolve)));
  expect(document.activeElement).toBe(button("Pair an iPhone"));
});

it("is the same dialog beside this machine's address", async () => {
  server.remote = READY;
  await act(async () => root.render(<ServersSettings initial="local" />));
  expect(count("remote_access_qr")).toBe(0);
  await click("Pair an iPhone");
  expect(code()).not.toBeNull();
  await click("Close");
  expect(document.documentElement.outerHTML).not.toContain("secret-token");
});

it("stays open beside this machine's address when the address drops, and says why", async () => {
  server.remote = READY;
  await act(async () => root.render(<ServersSettings initial="local" />));
  await click("Pair an iPhone");
  await announce({ on: true, address: null, error: "The tunnel stopped." });
  expect(said()).toContain("The tunnel stopped.");
  expect(document.documentElement.outerHTML).not.toContain("secret-token");
});

it("ignores another machine's Remote access", async () => {
  await open(OFF);
  await announce(READY, "vps");
  expect(code()).toBeNull();
  expect(button("Turn on Remote access")).toBeDefined();
});
