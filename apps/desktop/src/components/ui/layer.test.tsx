// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { popupTakesEscape } from "@/components/ui/layer";

let root: Root;
let unmarked = 0;
let left = 0;

// What the composer, Settings and Profile do: a document listener older than any popup.
const page = (event: KeyboardEvent) => {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  unmarked++;
  if (!popupTakesEscape()) left++;
};

const escape = () => act(async () => {
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await new Promise((done) => setTimeout(done, 50));
});

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  unmarked = left = 0;
  document.addEventListener("keydown", page);
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  document.removeEventListener("keydown", page);
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

test.each([
  ["dialog", <Dialog defaultOpen><DialogContent><DialogTitle>Rename</DialogTitle></DialogContent></Dialog>],
  ["menu", <DropdownMenu defaultOpen><DropdownMenuTrigger>More</DropdownMenuTrigger><DropdownMenuContent><DropdownMenuItem>Rename</DropdownMenuItem></DropdownMenuContent></DropdownMenu>],
])("Escape with focus on the page closes an open %s and nothing behind it", async (role, popup) => {
  await act(async () => root.render(popup));
  expect(document.querySelector(`[role="${role}"][data-open]`)).not.toBeNull();
  await escape();
  expect(unmarked).toBe(1);
  expect(left).toBe(0);
  expect(document.querySelector(`[role="${role}"][data-open]`)).toBeNull();
  await escape();
  expect(left).toBe(1);
});
