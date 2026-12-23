// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { readProjectImage, type ProjectAppearance } from "@/lib/projectAppearance";
import ProjectAppearancePicker from "./ProjectAppearancePicker";

// happy-dom decodes no image, so a real one is answered here and a wrong type is not.
vi.mock("@/lib/projectAppearance", async original => {
  const real = await original<typeof import("@/lib/projectAppearance")>();
  return { ...real, readProjectImage: vi.fn(real.readProjectImage) };
});

const image = "data:image/png;base64,AAAA";
const onChange = vi.fn<(value: ProjectAppearance) => void>();
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onChange.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function Picker({ start }: { start: ProjectAppearance }) {
  const [value, setValue] = useState(start);
  const [open, setOpen] = useState(false);
  return <TooltipProvider>
    <button id="row" onClick={() => setOpen(true)}>Icon</button>
    <ProjectAppearancePicker label="Icon" value={value} open={open} onOpenChange={setOpen}
      onChange={next => { onChange(next); setValue(next); }} />
  </TooltipProvider>;
}

const show = async (start: ProjectAppearance) => {
  await act(async () => root.render(<Picker start={start} />));
  await click("#row");
};
const click = (selector: string) => act(async () => document.querySelector<HTMLElement>(selector)!.click());
const press = (key: string) => act(async () => {
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
});
const upload = (file: File) => act(async () => {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
});
const button = (text: string) => [...document.querySelectorAll("button")].find(b => b.textContent === text);
const alert = () => document.querySelector('[role="alert"]')?.textContent;

it("uploads an image, says why a file was refused, and forgets that once closed", async () => {
  await show({ icon: "rocket", color: "red" });
  vi.mocked(readProjectImage).mockResolvedValueOnce(image);
  await upload(new File(["x"], "logo.png", { type: "image/png" }));
  expect(onChange).toHaveBeenLastCalledWith({ icon: "rocket", color: "red", image });
  expect(button("Replace image")).toBeDefined();

  await upload(new File(["x"], "notes.txt", { type: "text/plain" }));
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(alert()).toBe("Choose a PNG, JPEG, or WebP image.");
  await press("Escape");
  await click("#row");
  expect(button("Replace image")).toBeDefined();
  expect(alert()).toBeUndefined();
});

it("moves over the icons without giving up an image until one is chosen", async () => {
  await show({ icon: "folder", color: "gray", image });
  expect(document.activeElement).toBe(button("Replace image"));
  await act(async () => document.querySelector<HTMLElement>('[role="radio"][tabindex="0"]')!.focus());
  const first = document.activeElement;
  await press("ArrowRight");
  await press("ArrowRight");
  await press("ArrowDown");
  expect(document.activeElement).not.toBe(first);
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => (document.activeElement as HTMLElement).click());
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange.mock.lastCall![0].image).toBeUndefined();
});

it("goes back to the default and keeps the focus in the picker", async () => {
  await show({ icon: "rocket", color: "red" });
  await act(async () => { button("Use default")!.focus(); button("Use default")!.click(); });
  expect(onChange).toHaveBeenLastCalledWith({ icon: "folder", color: "gray" });
  expect(button("Use default")).toBeUndefined();
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Folder");
});
