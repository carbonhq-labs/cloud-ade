import { describe, expect, it } from "vitest";

import { orderProjects, projectMove } from "@/lib/space";
import type { Project } from "@/types/events";

const project = (path: string, space: string | null): Project => ({
  path,
  name: path,
  folders: [],
  icon: null,
  color: null,
  pinned: false,
  space,
  lastSelected: "2026-08-01T00:00:00Z",
  remote: null,
});

const projects = [
  project("/work/api", "Work"),
  project("/work/web", "Work"),
  project("/me/blog", "Personal"),
  project("/me/scratch", null),
];

describe("orderProjects", () => {
  const vps = project("carbon://vps/root/app", null);
  const merged = [...projects, vps];
  const paths = (list: Project[]) => list.map((p) => p.path);

  it("keeps the merged order when nothing is stored", () => {
    expect(paths(orderProjects(merged, []))).toEqual(paths(merged));
  });

  it("puts a remote project where the reader dropped it", () => {
    const order = [vps.path, ...paths(projects)];
    expect(paths(orderProjects(merged, order))).toEqual(order);
  });

  it("puts a project the order never named last", () => {
    expect(paths(orderProjects(merged, [vps.path, "/work/api"]))).toEqual([
      vps.path,
      "/work/api",
      "/work/web",
      "/me/blog",
      "/me/scratch",
    ]);
  });
});

describe("projectMove", () => {
  const a = project("a", "Work");
  const b = project("b", "Work");
  const hidden = project("hidden", "Personal");
  const pin = { ...project("pin", "Work"), pinned: true };

  it("counts intervening projects when moving in either direction", () => {
    const list = [a, hidden, pin, b];
    expect(projectMove(list, "a", "b")).toEqual({ delta: 3, pinned: undefined });
    expect(projectMove(list, "b", "a")).toEqual({ delta: -3, pinned: undefined });
  });

  it("inserts before a pin and after a non-pin even when Settings has them reversed", () => {
    const list = [a, hidden, pin];
    expect(projectMove(list, "a", "pin")).toEqual({ delta: 1, pinned: true });
    expect(projectMove(list, "pin", "a")).toEqual({ delta: -1, pinned: false });
    expect(projectMove([a, pin], "a", "pin")).toEqual({ delta: 0, pinned: true });
    expect(projectMove([pin, a], "pin", "a")).toEqual({ delta: 1, pinned: false });
  });

  it("ignores a drop when either project has disappeared", () => {
    expect(projectMove([a], "a", "b")).toBeNull();
    expect(projectMove([b], "a", "b")).toBeNull();
  });
});
