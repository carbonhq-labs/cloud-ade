const frameAttribute = "data-sheet-play-frame";
const nodeAttribute = "data-sheet-play-id";
const hotspotsAttribute = "data-sheet-play-hotspots";
const hotspotSelector = "a[href],button,input,textarea,select,summary,[data-sheet-play-hit]";
let showHotspots = false, flash, trail = [];

function post(data) {
  parent.postMessage(data, "*");
}
function reportFrame(event) {
  if (Array.isArray(event?.detail?.trail)) trail = event.detail.trail.slice(-128);
  const frame = document.querySelector("[" + frameAttribute + "]:not([hidden])");
  if (!frame) return;
  post({
    type: "sheet-play-frame",
    frame: frame.getAttribute(nodeAttribute),
    trail,
    size: (frame.getAttribute("data-sheet-play-size") || "").split(",").map(Number),
  });
}
function updateHotspots() {
  document.documentElement.toggleAttribute(hotspotsAttribute, showHotspots || flash !== undefined);
}
window.addEventListener("scroll", () => {
  post({ type: "sheet-play-scroll", position: { x: scrollX, y: scrollY } });
}, { passive: true });
document.addEventListener("sheet-play:navigate", reportFrame);
document.addEventListener("click", event => {
  if (!(event.target instanceof Element) || !event.target.closest("[" + frameAttribute + "]")
      || event.target.closest(hotspotSelector)) return;
  clearTimeout(flash);
  flash = setTimeout(() => { flash = undefined; updateHotspots(); }, 550);
  updateHotspots();
});
window.addEventListener("message", event => {
  if (event.source !== parent) return;
  if (event.data?.type === "sheet-play-restore") {
    if (typeof event.data.frame === "string") document.dispatchEvent(new CustomEvent("sheet-play:restore-frame", {
      detail: { frame: event.data.frame, trail: event.data.trail },
    }));
    scrollTo(Number(event.data.position?.x) || 0, Number(event.data.position?.y) || 0);
    showHotspots = event.data.hotspots === true;
    updateHotspots();
    reportFrame();
  }
  if (event.data?.type === "sheet-play-hotspots") {
    showHotspots = event.data.show === true;
    updateHotspots();
  }
});

// Shader stills load once the layer becomes visible, including after navigation.
const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const host = entry.target;
    const path = host.getAttribute("data-sheet-play-still");
    observer.unobserve(host);
    if (!path) continue;
    if (getComputedStyle(host).position === "static") host.style.position = "relative";
    const image = document.createElement("img");
    image.className = "sheet-play-still";
    image.alt = host.getAttribute("aria-label") || host.getAttribute("data-name") || "";
    image.draggable = false;
    let retries = 0;
    image.addEventListener("error", () => {
      if (++retries <= 2) setTimeout(() => { image.src = path + "&retry=" + retries; }, retries * 350);
    });
    host.prepend(image);
    image.src = path;
  }
});
for (const node of document.querySelectorAll("[data-sheet-play-still]")) observer.observe(node);
post({ type: "sheet-play-ready" });
