import { expect, it } from "vitest";
import { googleNotes, lookupFor } from "./connections";
import { activate, closeOutput, emptyTabs, handoffPage, pageFromRequest, requestedOutputs } from "./outputs";
import { csv, report } from "./checks";
import rows from "./handoff/checks.json";

it("keeps open outputs in order when revisiting a Page or Crew", () => {
  const tabs = activate(activate(emptyTabs, "page-0"), "browser");
  const revisited = activate(activate(tabs), "page-0");
  expect(revisited).toEqual({ active: "page-0", open: ["page-0", "browser"] });
  expect(closeOutput(revisited, "browser").active).toBe("page-0");
  expect(closeOutput(revisited, "page-0").active).toBe("browser");
  expect(closeOutput(closeOutput(tabs, "browser"), "page-0")).toEqual(emptyTabs);
  expect(closeOutput(activate(tabs), "browser").active).toBeUndefined();
});

it("routes a compound request to the viewer, canvas, artifact and Page", () => {
  expect(requestedOutputs("Check it in the browser, draw a diagram on Canvas, make an artifact and create a Page"))
    .toEqual(["browser", "canvas", "checks", "page-0"]);
  expect(requestedOutputs("Show connections")).toEqual(["access"]);
  expect(requestedOutputs("Open the web page")).toEqual(["browser"]);
  expect(requestedOutputs("Open the HTML page")).toEqual(["browser"]);
  expect(requestedOutputs("Start a thread to review changes")).toEqual([]);
  expect(lookupFor("Launch 5 threads to check GitHub")).toBeUndefined();
});

it("keeps a previous Page version when an Atom adds to an edited draft", () => {
  const page = { ...handoffPage, markdown: "My notes" };
  expect(pageFromRequest('Update this page with "Run again"', page)).toEqual({
    title: page.title, markdown: "My notes\n\nRun again", previous: "My notes",
  });
  expect(pageFromRequest("Create a Page called Launch checklist", page).title).toBe("Launch checklist");
});

it("keeps not-run, empty and unsuccessful connection results separate", () => {
  expect(lookupFor("Check $gmail")).toBe("gmail");
  expect(lookupFor("Check $gmail when disconnected")).toBe("disconnected");
  expect(lookupFor("Check $drive and $calendar")).toBe("combined");
  expect(googleNotes("combined")).toContain("Drive | 0 matches");
  expect(googleNotes("combined")).toContain("Calendar | Not run");
  expect(lookupFor("Check missing tag on $github")).toBe("missing");
  expect(lookupFor("Simulate GitHub timeout")).toBe("timeout");
});

it("exports the same rerun used in the artifact, including skipped checks", () => {
  expect(csv.split("\r\n")).toHaveLength(31);
  expect(rows.filter(row => row[2] === "pass")).toHaveLength(27);
  expect(rows.filter(row => row[2] === "skipped")).toHaveLength(3);
  expect(report).toContain(JSON.stringify(rows));
});
