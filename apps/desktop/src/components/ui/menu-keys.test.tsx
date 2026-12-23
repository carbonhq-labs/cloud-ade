// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";

import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

let root: Root;

const press = (key: string) => act(async () => {
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  await new Promise((done) => setTimeout(done, 30));
});
const lit = () => document.activeElement?.textContent;
const menus = () => document.querySelectorAll('[role="menu"][data-open]').length;

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(
    <DropdownMenu>
      <DropdownMenuTrigger>More</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem disabled>Undo</DropdownMenuItem>
        <DropdownMenuItem>Rename</DropdownMenuItem>
        <DropdownMenuItem disabled>Move</DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Sort</DropdownMenuSubTrigger>
          <DropdownMenuSubContent><DropdownMenuItem>Newest</DropdownMenuItem></DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem role="switch" aria-checked={false}>Fast</DropdownMenuItem>
        <DropdownMenuItem disabled>Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>,
  ));
  document.querySelector("button")!.focus();
  await press("ArrowDown");
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

test("arrows, Home and End pass over disabled rows", async () => {
  await press("Home");
  expect(lit()).toBe("Rename");
  await press("ArrowDown");
  expect(lit()).toBe("Sort");
  await press("ArrowUp");
  expect(lit()).toBe("Rename");
  await press("End");
  expect(lit()).toBe("Fast");
  await press("ArrowDown");
  expect(lit()).toBe("Fast");
});

test("a row keeps the role it is given", () => {
  expect([...document.querySelectorAll('[role="switch"]')].map((row) => row.textContent)).toEqual(["Fast"]);
});

test("Tab stays in the menu", async () => {
  await press("Home");
  await press("Tab");
  expect(menus()).toBe(1);
  expect(lit()).toBe("Rename");
});

test("a submenu sits outside its parent, and Escape in it closes both", async () => {
  await press("Home");
  await press("ArrowDown");
  await press("ArrowRight");
  expect(menus()).toBe(2);
  expect(lit()).toBe("Newest");
  expect(document.querySelector('[role="menu"] [role="menu"]')).toBeNull();
  await press("Escape");
  expect(menus()).toBe(0);
  expect(lit()).toBe("More");
});
