// @vitest-environment happy-dom
import { act, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { FloatingSidebar, revealRow } from "./AppShell";

afterEach(() => vi.restoreAllMocks());

function Row({ id, active }: { id: string; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active && ref.current) return revealRow(ref.current);
  }, [active]);
  return <div ref={ref} data-id={id} />;
}

// A closed card skips `scrollIntoView` under `content-visibility: hidden`
// (checked in WebKit and Chromium), so a row picked while it is closed must be
// scrolled to once it opens, and a reopen with nothing picked must not scroll.
it("scrolls a row selected while the floating sidebar was closed once it opens", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const scrolls: { id: string | undefined; open: string | undefined }[] = [];
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
    const card = this.closest<HTMLElement>(".sidebar-floating");
    scrolls.push({ id: (this as HTMLElement).dataset.id, open: card?.dataset.open });
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (open: boolean, active: string) => act(() => root.render(
    <FloatingSidebar open={open} onHover={() => {}}>
      <Row id="a" active={active === "a"} />
      <Row id="b" active={active === "b"} />
    </FloatingSidebar>,
  ));
  try {
    render(true, "a");
    expect(scrolls).toEqual([{ id: "a", open: "true" }]);
    render(false, "a");
    render(false, "b");
    expect(scrolls).toHaveLength(1);
    render(true, "b");
    expect(scrolls).toEqual([{ id: "a", open: "true" }, { id: "b", open: "true" }]);
    render(false, "b");
    render(true, "b");
    expect(scrolls).toHaveLength(2);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
