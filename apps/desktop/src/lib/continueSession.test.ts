import { beforeEach, expect, it, vi } from "vitest";
import { continuationProject, moveConversation, otherCheckouts } from "./continueSession";
import { groupProjects } from "./projectMachines";
import { invoke } from "./transport";
import type { Project } from "@/types/events";

vi.mock("./transport", async original => ({ ...await original<typeof import("./transport")>(), invoke: vi.fn() }));
const cloud = vi.hoisted(() => ({ hosted: false, answers: true, wake: vi.fn(async () => {}) }));
vi.mock("./cloudThreads", () => ({ isHostedThread: () => cloud.hosted, cloudAnswers: async () => cloud.answers, wakeCloudThread: cloud.wake }));
const call = vi.mocked(invoke);
const target = "carbon://desk/home/carbon";
beforeEach(() => { call.mockReset(); cloud.wake.mockClear(); Object.assign(cloud, { hosted: false, answers: true }); });

it("allows a Cloud session to return to the linked checkouts but never reuses a task machine", () => {
  const cloud = "carbon://cloud-task/home/carbon";
  const projects = groupProjects(["/app", target, cloud].map(path => ({
    path, name: "Carbon", remote: "github.com/example/carbon",
  } as Project)));
  const project = continuationProject(projects, cloud)!;
  expect(otherCheckouts(project, "cloud-task").map(p => p.path)).toEqual(["/app", target]);
  expect(otherCheckouts(project, "desk").map(p => p.path)).toEqual(["/app"]);
  expect(continuationProject(projects, "carbon://other/unknown")).toBeUndefined();
});

it("wakes the target before capture and routes the restore to its own server", async () => {
  const stages: string[] = [];
  const transfer = { repo: "snapshot" };
  call.mockResolvedValueOnce(null).mockResolvedValueOnce("base").mockResolvedValueOnce([{ harness: "codex", available: true }])
    .mockResolvedValueOnce(transfer).mockResolvedValueOnce({ sessionId: "moved" });
  const result = await moveConversation("source", "codex", target, true, s => stages.push(s), () => true);
  expect(stages).toEqual(["Waking", "Setting up", "Capturing", "Restoring"]);
  expect(call.mock.calls).toEqual([
    ["wake_server", { server: "desk" }, "local"],
    ["continuation_target", { cwd: target }, "desk"],
    ["agent_availability", {}, "desk"],
    ["capture_continuation", { sessionId: "source", target: "base" }],
    ["restore_continuation", { cwd: target, transfer }, "desk"],
  ]);
  expect(result?.sessionId).toBe("moved");
});

it("stops before restore if navigation or a new turn overtakes capture", async () => {
  let current = true;
  call.mockResolvedValueOnce("base").mockResolvedValueOnce([{ harness: "codex", available: true }])
    .mockImplementationOnce(async () => { current = false; });
  expect(await moveConversation("source", "codex", "/app", false, vi.fn(), () => current)).toBeUndefined();
  expect(call).toHaveBeenCalledTimes(3);
});

it("keeps messages on the original machine if the agent is unavailable", async () => {
  call.mockResolvedValueOnce("base").mockResolvedValueOnce([{ harness: "codex", available: false, reason: "Install Codex" }]);
  await expect(moveConversation("source", "codex", "/app", false, vi.fn(), () => true)).rejects.toThrow("Install Codex");
  expect(call).toHaveBeenCalledTimes(2);
});

it("wakes a sleeping Cloud thread before reading it, and leaves an awake one be", async () => {
  Object.assign(cloud, { hosted: true, answers: false });
  const answer = async (command: string) => command === "continuation_target" ? "base" : command === "agent_availability" ? [{ harness: "codex", available: true }] : {};
  call.mockImplementation(answer as never);
  cloud.wake.mockImplementation(async () => { expect(call).not.toHaveBeenCalledWith("capture_continuation", expect.anything()); });
  await moveConversation("source", "codex", "/app", false, vi.fn(), () => true);
  expect(cloud.wake).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith("capture_continuation", { sessionId: "source", target: "base" });
  cloud.answers = true;
  await moveConversation("source", "codex", "/app", false, vi.fn(), () => true);
  expect(cloud.wake).toHaveBeenCalledTimes(1);
});
