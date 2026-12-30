import { describe, expect, it } from "vitest";
import { messageProperties } from "@/lib/messageEvent";
import { fixedChoice, settingName } from "@/lib/settingReport";
import { ACTIONS } from "@/lib/transport";
import { tabKind, viewName } from "@/lib/viewName";
import { closedProperties } from "@/lib/webAnalytics";

describe("closedProperties", () => {
  it("keeps allowed names, counts and flags and drops free text and unknown flags", () => {
    expect(closedProperties({
      feature: "fork_session",
      images: 2,
      slash: true,
      steer: true,
      prompt: "fix the bug in main.rs",
      path: "/Users/me/project",
      email: "me@example.com",
      empty: "",
      long: "a".repeat(65),
      source: "app",
      $set: "x",
      gone: undefined,
    })).toEqual({ feature: "fork_session", images: 2, slash: true });
  });
});

describe("viewName", () => {
  const tasks = { page: "tasks" as const, sessionId: "8f1c-session" };

  it("names a session's tab by its kind, never its id", () => {
    expect(viewName(tasks, "chat", true)).toBe("session:chat");
    expect(viewName(tasks, "terminal:abc123", true)).toBe("session:terminal");
    expect(viewName(tasks, "doc:local:/Users/me/notes.md", true)).toBe("session:doc");
    expect(viewName(tasks, "newtab:7", true)).toBe("session:new_tab");
  });

  it("names the new task composer, pages and settings tabs", () => {
    expect(viewName(tasks, "chat", false)).toBe("new_task");
    expect(viewName({ page: "issues", sessionId: null }, "chat", true)).toBe("issues");
    expect(viewName({ page: "settings", tab: "general", returnTo: tasks }, "chat", true)).toBe("settings:general");
  });

  it("keeps plain tabs whole", () => {
    expect(tabKind("changes")).toBe("changes");
  });
});

describe("messageProperties", () => {
  it("counts and buckets without the text", () => {
    const props = messageProperties("look at @src/app.ts and @lib", [{ isImage: true }, { isImage: false }], "steer", "claude_code");
    expect(props).toEqual({
      harness: "claude_code",
      delivery: "steer",
      images: 1,
      files: 1,
      slash: false,
      slash_command: undefined,
      mentions: 2,
      length: "lt_100",
    });
  });

  it("names a built-in command and hides the reader's own", () => {
    expect(messageProperties("/compact", [], "turn", "codex").slash_command).toBe("compact");
    expect(messageProperties("/deploy-acme now", [], "turn", "codex").slash_command).toBe("other");
    expect(messageProperties("x".repeat(5000), [], "new", "pi").length).toBe("lt_10k");
  });
});

describe("setting values", () => {
  it("turns a row's label into a name", () => {
    expect(settingName("Open at login")).toBe("open_at_login");
    expect(settingName("Pick model…")).toBe("pick_model");
  });

  it("sends fixed choices and drops ids and names", () => {
    expect(fixedChoice(true)).toBe(true);
    expect(fixedChoice(7)).toBe(7);
    expect(fixedChoice("dark")).toBe("dark");
    expect(fixedChoice("auto-pick")).toBe("auto-pick");
    expect(fixedChoice("0b6f7c1e-2d4f-4a7b-9c1d-3e5f7a9b1c2d")).toBeUndefined();
    expect(fixedChoice("MacBook Pro Microphone")).toBeUndefined();
    expect(fixedChoice("claude-opus-5-5")).toBeUndefined();
  });
});

describe("ACTIONS", () => {
  it("leaves out what Rust or message_sent already counts", () => {
    for (const counted of ["send_msg", "fork_session", "merge_pr", "connect_linear", "set_session_flags",
      "share_port", "add_server", "add_ssh_server", "set_remote_access", "browser_open", "track_event"]) {
      expect(ACTIONS.has(counted), counted).toBe(false);
    }
  });
});
