// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { newLayer, type Layer } from "../document";
import { createFrameStatuses, FrameStatuses } from "../reactStatus";
import { ReactBody, ReactRuns } from "./ReactBody";
import { createFrameSlots, type FrameSlots, type Runner } from "./frameSlots";
import type { CanvasSdkApi } from "./parts";

vi.mock("virtual:react-frame-runtime", () => ({ runtime: "", tailwind: "" }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
  document.body.replaceChildren();
});

/** One layer's component on a board, its frame started by hand, beside a composer to type in. */
async function mount(style: Record<string, string> = {}, paused = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let layer: Layer = { ...newLayer("React", "p", null, 0, 0), name: "Card", code: "export default () => <p>one</p>;" };
  layer.style = { ...layer.style, ...style };
  document.body.innerHTML = '<textarea></textarea><div class="cs-board"><div tabindex="-1" data-layer></div></div>';
  const composer = document.querySelector("textarea")!,
    el = document.querySelector<HTMLElement>("[data-layer]")!;
  let live = false,
    asked: Runner | undefined;
  const api = { element: () => el, leave: vi.fn() } as unknown as CanvasSdkApi;
  const slots = { request: (runner: Runner) => ((asked = runner), { settled() {}, release() {} }), check() {} } as unknown as FrameSlots;
  const runs = { slots, canvas: "canvas", paused, stays: () => false };
  const statuses = createFrameStatuses();
  const root = createRoot(el);
  const render = () => act(async () => root.render(
    <FrameStatuses.Provider value={statuses}><ReactRuns.Provider value={runs}><ReactBody layer={layer} live={live} api={api} /></ReactRuns.Provider></FrameStatuses.Provider>,
  ));
  await render();
  const frame = () => el.querySelector("iframe");
  return {
    composer, el, frame, api,
    asked: () => !!asked,
    start: () => act(async () => asked!.start()),
    stop: () => act(async () => asked!.stop()),
    set: (next: { live?: boolean; code?: string }) => {
      live = next.live ?? live;
      if (next.code) layer = { ...layer, code: next.code };
      return render();
    },
    say: (message: object) => act(async () => {
      const event = new MessageEvent("message", { data: { carbonReact: true, ...message } });
      Object.defineProperty(event, "source", { value: frame()!.contentWindow });
      window.dispatchEvent(event);
    }),
    unmount: () => act(async () => root.unmount()),
  };
}

const hug = { width: "fit-content", height: "fit-content" };

it("gives a hugging component no more than the largest size", async () => {
  const card = await mount(hug);
  await card.start();
  await card.say({ type: "size", width: 1e9, height: 40 });
  expect([card.frame()!.style.width, card.frame()!.style.height]).toEqual(["16384px", "40px"]);
  await card.unmount();
});

/** Components on one board with the real slots, each settling as a browser's frame would. */
async function boardOf(codes: string[], most: number) {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.innerHTML = '<div class="cs-board"></div>';
  const box = (left: number) => () => ({ left, right: left + 100, top: 0, bottom: 100, width: 100, height: 100 }) as DOMRect;
  const board = document.querySelector<HTMLElement>(".cs-board")!;
  board.getBoundingClientRect = box(0);
  const layers = codes.map((code, i) => ({ ...newLayer("React", "p", null, 0, 0), id: "l" + i, name: "L" + i, code }) as Layer);
  const els = new Map(layers.map((l) => [l.id, board.appendChild(document.createElement("div"))]));
  for (const el of els.values()) el.getBoundingClientRect = box(0);
  const slots = createFrameSlots({ most });
  const statuses = createFrameStatuses();
  const runs = { slots, canvas: "canvas", paused: false, stays: () => false };
  const api = { element: (id: string) => els.get(id), leave: () => {} } as unknown as CanvasSdkApi;
  const roots = layers.map((l) => createRoot(els.get(l.id)!));
  let live: string | null = null;
  const render = () => act(async () => roots.forEach((root, i) => root.render(
    <FrameStatuses.Provider value={statuses}><ReactRuns.Provider value={runs}><ReactBody layer={layers[i]} live={live === layers[i].id} api={api} /></ReactRuns.Provider></FrameStatuses.Provider>,
  )));
  /** Lets every frame that may start do so. */
  const settle = async () => {
    for (let i = 0; i < codes.length * 2; i++) {
      await act(async () => vi.advanceTimersByTime(300));
      await act(async () => {
        for (const frame of document.querySelectorAll("iframe")) {
          const event = new MessageEvent("message", { data: { carbonReact: true, type: "ready" } });
          Object.defineProperty(event, "source", { value: frame.contentWindow });
          window.dispatchEvent(event);
        }
      });
    }
  };
  await render();
  await settle();
  return {
    settle,
    running: () => layers.filter((l) => els.get(l.id)!.querySelector("iframe")).map((l) => l.id).join(" "),
    errors: () => layers.filter((l) => els.get(l.id)!.querySelector(".ce-react-error")).map((l) => l.id).join(" "),
    enter: (id: string | null) => ((live = id), render()),
    place: (id: string, left: number) => void (els.get(id)!.getBoundingClientRect = box(left)),
    set: (id: string, code: string) => {
      const i = layers.findIndex((l) => l.id === id);
      layers[i] = { ...layers[i], code };
      return render();
    },
    unmount: () => act(async () => roots.forEach((root) => root.unmount())),
  };
}

const good = "export default () => <p>one</p>;";
const bad = "export default () => <p>;";

it("gives up a slot off screen as soon as the reader leaves the component", async () => {
  const board = await boardOf([good, good], 1);
  expect(board.running()).toBe("l0");
  await board.enter("l0");
  board.place("l0", 5000);
  await board.settle();
  expect(board.running()).toBe("l0");
  await board.enter(null);
  await board.settle();
  expect(board.running()).toBe("l1");
  await board.unmount();
});

it("shows every error in code that doesn't compile, and keeps no slot for it", async () => {
  const board = await boardOf([bad, bad, bad, good, good], 2);
  expect(board.errors()).toBe("l0 l1 l2");
  expect(board.running()).toBe("l3 l4");
  // Broken while it runs, one hands its slot on; fixed, it waits its turn like any other.
  await board.set("l3", bad);
  await board.settle();
  expect(board.errors()).toBe("l0 l1 l2 l3");
  await board.set("l0", good);
  await board.settle();
  expect([board.running(), board.errors()]).toEqual(["l0 l4", "l1 l2 l3"]);
  await board.unmount();
});

it("shows its name at the size it had once stopped, and takes a new size when it runs again", async () => {
  const card = await mount({ ...hug, height: "80px" });
  await card.start();
  await card.say({ type: "ready" });
  await card.say({ type: "size", width: 240, height: 80 });
  expect(card.el.querySelector(".cs-placeholder")).toBeNull();
  await card.stop();
  const name = () => card.el.querySelector<HTMLElement>(".cs-placeholder");
  expect(card.frame()).toBeNull();
  expect(name()?.textContent).toBe("React · Card");
  // Only the side that hugs: the other comes from the layer.
  expect([name()!.style.width, name()!.style.height]).toEqual(["240px", ""]);
  await card.start();
  expect(name()!.style.width).toBe("240px");
  await card.say({ type: "ready" });
  await card.say({ type: "size", width: 300, height: 80 });
  expect(name()).toBeNull();
  expect(card.frame()!.style.width).toBe("300px");
  await card.unmount();
});

it("stays loading through an error that isn't fatal, and shows it", async () => {
  const card = await mount();
  await card.start();
  await card.say({ type: "error", message: "Couldn't load a.css" });
  expect(card.el.querySelector(".cs-placeholder")?.textContent).toBe("React · Card");
  expect(card.el.querySelector(".cs-react-note")?.textContent).toBe("Couldn't load a.css");
  await card.say({ type: "ready" });
  expect(card.el.querySelector(".cs-placeholder")).toBeNull();
  expect(card.el.querySelector(".cs-react-note")?.textContent).toBe("Couldn't load a.css");
  await card.unmount();
});

it("says when a component is still loading after ten seconds", async () => {
  vi.useFakeTimers();
  const card = await mount();
  // Waiting its turn is not loading.
  await act(async () => vi.advanceTimersByTime(20_000));
  expect(card.el.textContent).toBe("React · Card");
  await card.start();
  await act(async () => vi.advanceTimersByTime(9_900));
  expect(card.el.textContent).toBe("React · Card");
  await act(async () => vi.advanceTimersByTime(200));
  expect(card.el.textContent).toBe("React · Card · still loading");
  await card.unmount();
});

it("takes the keyboard when entered, and leaves it with the composer when code changes after", async () => {
  const card = await mount();
  await card.start();
  await card.say({ type: "ready" });
  card.el.focus();
  await card.set({ live: true });
  expect(document.activeElement).toBe(card.frame());
  card.composer.focus();
  await card.set({ code: "export default () => <p>two</p>;" });
  expect(document.activeElement).toBe(card.composer);
  await card.unmount();
});

it("takes the keyboard again when code changes under a reader still in the component", async () => {
  const card = await mount();
  await card.start();
  await card.say({ type: "ready" });
  await card.set({ live: true });
  const first = card.frame();
  await card.set({ code: "export default () => <p>two</p>;" });
  expect(card.frame()).not.toBe(first);
  expect(document.activeElement).toBe(card.frame());
  await card.unmount();
});

it("leaves the keyboard alone when an entered component starts late", async () => {
  const card = await mount();
  card.el.focus();
  await card.set({ live: true });
  card.composer.focus();
  await card.start();
  expect(card.frame()).not.toBeNull();
  expect(document.activeElement).toBe(card.composer);
  await card.unmount();
});

it("asks for no frame while the canvas holds its components back", async () => {
  const card = await mount({}, true);
  expect(card.asked()).toBe(false);
  expect(card.el.textContent).toBe("React · Card · paused");
  await card.set({ live: true });
  expect(card.api.leave).toHaveBeenCalled();
  await card.unmount();
});

it("marks the canvas before a frame can run, and lifts it with the last one", async () => {
  const mark = () => localStorage.getItem("canvas-components-running:canvas");
  const card = await mount();
  expect(mark()).toBeNull();
  await card.start();
  expect(JSON.parse(mark()!)).toHaveLength(1);
  await card.say({ type: "ready" });
  expect(mark()).toBe("[]");
  await card.unmount();
  expect(mark()).toBeNull();
});
