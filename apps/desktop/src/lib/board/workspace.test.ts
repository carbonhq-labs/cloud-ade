// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { invoke, LOCAL } from "@/lib/transport";
import { loadOverview, request, selectWorkspace, signOut } from "@/lib/workspaceCloud";
import { boardSession } from "./session";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", "http://127.0.0.1:4719"));
vi.mock("@/lib/transport", () => ({ invoke: vi.fn(async () => {}), LOCAL: "local" }));

it("selects only the active paid workspace, then clears the server on sign-out", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  const workspaces = [{ id: "team", plan: "plus" }, { id: "free" }, { id: "other", plan: "plus" }];
  vi.stubGlobal("fetch", async (url: string) => url.endsWith("/overview")
    ? Response.json({ user: { id: "one" }, local: true, organizationBoard: true, boardHandle: "ada", workspaces })
    : Response.json({}, { headers: { "set-auth-token": "fixture" } }));
  try {
    await request("api/auth/sign-in/email", {});
    await loadOverview();
    await boardSession().ready;
    expect(boardSession().scope).toBe("team:one");
    expect(invoke).toHaveBeenCalledWith("board_session", { workspace: "team", member: "one", handle: "ada", token: "fixture" }, LOCAL);
    selectWorkspace("free");
    await boardSession().ready;
    expect(boardSession().scope).toBe("");
    expect(invoke).toHaveBeenLastCalledWith("board_session", { workspace: null }, LOCAL);
    selectWorkspace("other");
    await boardSession().ready;
    expect(boardSession().scope).toBe("other:one");
    await signOut();
    await boardSession().ready;
    expect(boardSession().scope).toBe("");
    expect(invoke).toHaveBeenLastCalledWith("board_session", { workspace: null }, LOCAL);
  } finally {
    vi.unstubAllGlobals();
    localStorage.clear();
  }
});
