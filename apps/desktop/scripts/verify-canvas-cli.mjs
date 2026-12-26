import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile, readFile, access, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { pdfkitDifference } from "./pdfkitDiff.mjs";
import { pdfPages } from "./pdfPages.mjs";
import { stopChild } from "./stopChild.mjs";

const cli =
  process.env.CANVAS_TEST_CLI ?? fileURLToPath(new URL("../../cli/target/debug/carbon", import.meta.url));
const server =
  process.env.CANVAS_TEST_SERVER ??
  fileURLToPath(new URL("../src-tauri/target/debug/carbon-serve", import.meta.url));
await Promise.all([access(cli), access(server)]);
const home = await realpath(await mkdtemp(path.join(tmpdir(), "canvas-")));
if (process.env.CANVAS_TEST_CHROMIUM) await symlink(process.env.CANVAS_TEST_CHROMIUM, path.join(home, "chromium"), "dir");
const project = path.join(home, "project");
await mkdir(project);
const env = {
  ...process.env,
  CARBON_HOME: home,
  CARBON_ENDPOINT: path.join(home, "carbon.sock"),
  CARBON_NO_ANALYTICS: "1",
  CARBON_SESSION_ID: "canvas-preview-test",
};
const child = spawn(server, ["--port", "0"], { env, stdio: "ignore" });
let canvas;
let count = 0;
function run(args, expectedError) {
  const options = ["canvas", "--project", project, ...(canvas ? ["--canvas", canvas] : [])];
  const result = spawnSync(cli, [...options, ...args], { env, encoding: "utf8", timeout: 135000 });
  if (result.error) throw result.error;
  if (expectedError) {
    assert.notEqual(result.status, 0, args.join(" "));
    assert.match(result.stderr, expectedError);
  } else {
    assert.equal(result.status, 0, args.join(" ") + "\n" + result.stderr);
  }
  count++;
  if (!expectedError) return args.includes("screenshot") || args.includes("export") ? result.stdout.trim() : JSON.parse(result.stdout);
}

try {
  for (let i = 0; ; i++) {
    try {
      await access(env.CARBON_ENDPOINT);
      break;
    } catch (err) {
      if (i > 200 || child.exitCode !== null) throw err;
      await delay(50);
    }
  }
  assert.deepEqual(run(["projects"]), []);
  run(["--revision", "stale", "attach"], /revision applies to document/i);
  run(["attach"]);
  assert.equal(run(["projects"])[0].path, project);
  run(["folder", "designs"]);
  canvas = run(["create"]).name;
  assert.equal(run(["search", canvas]).canvases[0].name, canvas);
  const first = run(["read"]);
  assert.equal(first.data.pages[0].id, "page-1");
  const id = (...args) => run(args).data.id;
  const page = id("page", "add", "Checkout");
  run(["--revision", first.revision, "page", "rename", page, "Stale"], /revision changed/i);
  run(["page", "rename", page, "Cart"]);
  const frame = id("layer", "add", "Frame", page);
  assert.deepEqual(run(["layer", "presets"]).data.Phone["iPhone 16"], [393, 852]);
  run(["layer", "preset", frame, "iPhone 16"]);
  const text = id("layer", "add", "Text", page, "--parent", frame);
  const duplicates = run(["layer", "duplicate", frame, "--count", "2", "--offset", "-8,12"]).data.copies;
  const rowCopy = duplicates[1];
  run(["preview", "layer", "text", rowCopy.idMap[text], "Copy"]);
  const nested = run(["preview", "layer", "duplicate", frame, "--parent", rowCopy.id]).data.copies[0];
  run(["preview", "layer", "style", nested.idMap[text], "opacity", "75%"]);
  run(["preview", "save"]);
  const copied = run(["read"]).data.elements;
  assert.equal(copied.find(layer => layer.id === nested.id).parent, rowCopy.id);
  assert.equal(copied.find(layer => layer.id === nested.idMap[text]).style.opacity, "75%");
  assert.equal(copied.find(layer => layer.id === rowCopy.idMap[text]).text, "Copy");
  assert.equal(copied.find(layer => layer.id === rowCopy.id).y, 24);
  for (const { id } of duplicates) run(["layer", "remove", id]);
  const accent = id("token", "add", "Color", "accent", "#112233");
  const markup = '<div style="display:flex;gap:8px">\n <span style="color:var(--accent)">Inbox</span>\n</div>';
  const rowIds = run(["preview", "layer", "html", page, "--parent", frame, "--markup", markup]).data.ids;
  const group = run(["preview", "read"]).data.elements.filter(l => rowIds.includes(l.id));
  assert.deepEqual(group.map(l => l.kind), ["Frame", "Text"]);
  assert.equal(group[0].parent, frame);
  assert.equal(group[0].style.flexDirection, "row");
  assert.equal(group[1].parent, rowIds[0]);
  assert.equal(group[1].effects[0].fields.color, "@" + accent);
  run(["preview", "cancel"]);
  run(["layer", "html", page, "--markup", "<div><button>Go</button></div>"], /unsupported.*button/i);
  run(["layer", "html", page, "--markup", "<span>A</span><span>B</span>"], /one HTML group/i);
  run(["layer", "html", page, "--markup", '<svg style="margin:1px"></svg>'], /unsupported SVG style/i);
  const svgGroup = '<div style="font-size:32px;padding:1em;color:var(--accent)">' +
    '<span>Title</span><svg style="width:100px;height:75px"><rect width="10" height="10" fill="currentColor"/></svg></div>';
  const svgIds = run(["preview", "layer", "html", page, "--markup", svgGroup]).data.ids;
  const svgLayers = run(["preview", "read"]).data.elements.filter(l => svgIds.includes(l.id));
  assert.equal(svgLayers[0].style.fontSize, "32px");
  assert.equal(svgLayers[1].style.fontSize, "inherit");
  assert.equal(svgLayers[2].style.width, "100px");
  assert.equal(svgLayers[2].style.height, "75px");
  assert.equal(svgLayers[3].effects[0].fields.color, "@" + accent);
  run(["preview", "cancel"]);
  const beforeStyle = run(["read"]);
  run(["layer", "style", frame, "width=240px", "bogus=80px"], /unsupported/i);
  assert.deepEqual(run(["read"]), beforeStyle);
  run(["layer", "style", frame, "width=240px", "height=80px"]);
  run(["undo"]);
  assert.deepEqual(run(["read"]), beforeStyle);
  const capturePage = id("page", "add", "Capture checks");
  const rounded = id("layer", "add", "Frame", capturePage);
  run(["layer", "resize", rounded, "80px", "80px"]);
  const squareChild = id("layer", "add", "Rectangle", capturePage, "--parent", rounded);
  run(["layer", "move", squareChild, "0", "0"]);
  run(["layer", "resize", squareChild, "80px", "80px"]);
  const snapshot = async layer => {
    const result = run(["screenshot", layer, "--out", path.join(home, "capture.png")]);
    return readFile(result);
  };
  const line = id("layer", "add", "Vector", capturePage, "--path", "M0 0 L90 0");
  const lineStroke = run(["effect", "list", line]).data.find(effect => effect.kind === "Stroke");
  run(["effect", "set", line, lineStroke.id, "width", "10px"]);
  const linePng = await readFile(run(["export", line, "--format", "png", "--out", path.join(home, "line.png")]));
  assert.deepEqual([linePng.readUInt32BE(16), linePng.readUInt32BE(20)], [90, 10]);
  // A picture grows to hold what is drawn outside the layer, and only then.
  const drawnSize = async (layer, format = "png", ...more) => {
    const bytes = await readFile(run(["export", layer, "--format", format, ...more, "--out", path.join(home, "drawn." + format)]));
    if (format === "png") return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
    // Chromium rounds a page to the nearest 1/300 inch.
    return pdfPages(bytes).flatMap(page => [Math.round(page.width), Math.round(page.height)]);
  };
  const badged = id("layer", "add", "Frame", capturePage), badge = id("layer", "add", "Rectangle", capturePage, "--parent", badged);
  run(["layer", "resize", badged, "100px", "100px"]);
  run(["layer", "resize", badge, "40px", "40px"]);
  run(["layer", "move", badge, "80", "30"]);
  assert.deepEqual(await drawnSize(badged), [100, 100], "a clipping frame holds its child in");
  const ring = run(["effect", "add", badge, "Outline"]).data.id;
  run(["effect", "set", badge, ring, "width", "6px"]);
  assert.deepEqual(await drawnSize(badge), [46, 52], "a clipping frame around the layer hides its outline on the right");
  run(["layer", "style", badged, "overflow", "visible"]);
  assert.deepEqual(await drawnSize(badged), [126, 100]);
  assert.deepEqual(await drawnSize(badge), [52, 52]);
  assert.deepEqual(await drawnSize(badge, "png", "--scale", "3"), [156, 156]);
  assert.deepEqual(await drawnSize(badge, "pdf"), [52, 52]);
  const shot = await readFile(run(["screenshot", badge, "--out", path.join(home, "badge.png")]));
  assert.deepEqual([shot.readUInt32BE(16), shot.readUInt32BE(20)], [52, 52]);
  const { width: badgeWidth, height: badgeHeight } = run(["layer", "measure", badge]).data;
  assert.deepEqual([badgeWidth, badgeHeight], [40, 40]);
  run(["effect", "set", badge, ring, "offset", "--", "-6px"]);
  assert.deepEqual(await drawnSize(badge), [40, 40], "a stroke inside the edge takes no room");
  const glow = run(["effect", "add", badge, "Shadow"]).data.id;
  for (const [field, value] of [["x", "3px"], ["y", "4px"], ["blur", "7px"], ["spread", "6px"]]) run(["effect", "set", badge, glow, field, value]);
  assert.deepEqual(await drawnSize(badge), [66, 66], "a shadow gets its blur and spread on each side");
  const plate = (width, height, ...pairs) => {
    const layer = id("layer", "add", "Rectangle", capturePage);
    run(["layer", "style", layer, `width=${width}px`, `height=${height}px`, ...pairs]);
    return layer;
  };
  const withEffect = (layer, kind, fields) => {
    const effect = run(["effect", "add", layer, kind]).data.id;
    for (const [field, value] of Object.entries(fields)) run(["effect", "set", layer, effect, field, "--", value]);
    return layer;
  };
  const leaf = withEffect(plate(60, 60, "borderTopLeftRadius=60px"), "Outline", { width: "2px", offset: "-2px" });
  assert.deepEqual(await drawnSize(leaf), [60, 60], "one large corner stays inside its box");
  const cast = withEffect(plate(80, 60), "Filter", { type: "drop-shadow", amount: "0px 0px 20px #000000" });
  assert.deepEqual(await drawnSize(cast), [160, 140], "a drop-shadow filter gets twice its blur");
  const bar = withEffect(plate(60, 4), "Outline", { width: "3px", offset: "-3px" });
  assert.deepEqual(await drawnSize(bar), [60, 6], "an inside stroke too deep for its layer is drawn outside it");
  // Chromium draws a box on whole pixels, so one that lies between them must export as sharp as one that doesn't.
  const hairline = id("layer", "add", "Vector", capturePage, "--path", "M0 0.5 L90 0.5");
  const thin = withEffect(plate(40, 40), "Outline", { width: "1px", offset: "-0.5px" });
  for (const layer of [hairline, thin]) {
    run(["layer", "move", layer, "20", "20"]);
    const whole = await snapshot(layer);
    for (const at of ["20.3", "20.5", "20.7"]) {
      run(["layer", "move", layer, at, at]);
      assert.deepEqual(await snapshot(layer), whole, `a thin stroke at ${at} is whole`);
    }
  }
  const open = id("layer", "add", "Frame", capturePage), dent = id("layer", "add", "Rectangle", capturePage, "--parent", open);
  run(["layer", "style", open, "width=60px", "height=60px", "overflow=visible"]);
  run(["layer", "style", dent, "width=40px", "height=40px"]);
  run(["layer", "move", dent, "40", "10"]);
  for (const { id: fill } of run(["effect", "list", dent]).data) run(["effect", "remove", dent, fill]);
  assert.deepEqual(await drawnSize(open), [60, 60], "a child that draws nothing takes no room");
  withEffect(dent, "Inner shadow", { x: "4px" });
  assert.deepEqual(await drawnSize(open), [80, 60], "an inner shadow is drawn without a fill");
  // The space that hangs at the end of a line is not underlined.
  const terms = id("layer", "add", "Text", capturePage);
  run(["layer", "text", terms, "Read the full terms here before you sign the form", "--runs",
    JSON.stringify([{ start: 5, end: 40, style: { color: "#2060e0", textDecoration: "underline" } }])]);
  for (let width = 70; width <= 140; width += 10) {
    run(["layer", "style", terms, `width=${width}px`]);
    assert.equal((await drawnSize(terms))[0], width, `an underlined link in ${width}px`);
  }
  run(["layer", "move", dent, "20000", "10"]);
  run(["export", open, "--format", "png", "--out", path.join(home, "far.png")], /20040×60, with what shows outside.*lower the scale, or shrink or clip/i);
  // A round frame hides its square's corners, so a neighbour just past it still counts.
  const wall = id("layer", "add", "Frame", capturePage), photo = id("layer", "add", "Frame", capturePage, "--parent", wall);
  run(["layer", "style", wall, "width=200px", "height=200px", "overflow=visible"]);
  run(["layer", "style", photo, "width=120px", "height=120px", "borderRadius=60px", "rotate=45deg"]);
  run(["layer", "move", photo, "100", "50"]);
  for (const [parent, x, y, width, height] of [[photo, 0, 0, 120, 120], [wall, 160, 10, 80, 30]]) {
    const tile = id("layer", "add", "Rectangle", capturePage, "--parent", parent);
    run(["layer", "style", tile, `width=${width}px`, `height=${height}px`]);
    run(["layer", "move", tile, String(x), String(y)]);
  }
  assert.deepEqual(await drawnSize(wall), [240, 200], "a badge beside a turned round photo is whole");
  // The same slide is the same page however many come before it.
  const slide = id("layer", "add", "Frame", capturePage), title = id("layer", "add", "Text", capturePage, "--parent", slide);
  run(["layer", "style", slide, "width=1920px", "height=1080px", "overflow=visible"]);
  run(["layer", "text", title, "Growth in every region, up again this year"]);
  run(["layer", "style", title, "width=max-content", "fontSize=140px", "lineHeight=1"]);
  run(["layer", "move", title, "40", "0"]);
  withEffect(title, "Text stroke", { width: "4px" });
  const deck = path.join(home, "deck.pdf");
  run(["export", ...Array(40).fill(slide), "--format", "pdf", "--out", deck]);
  const sheets = new Set(pdfPages(await readFile(deck)).map(page => `${page.width}×${page.height}`));
  assert.equal(sheets.size, 1, `equal slides print as ${[...sheets].join(" and ")}`);
  const square = await snapshot(rounded);
  run(["layer", "style", rounded, "borderRadius", "20px"]);
  const uniform = await snapshot(rounded);
  assert.notDeepEqual(uniform, square);
  run(["layer", "style", rounded, "borderRadius", "0px"]);
  for (const corner of ["TopLeft", "TopRight", "BottomRight", "BottomLeft"]) {
    run(["layer", "style", rounded, "border" + corner + "Radius", "20px"]);
  }
  assert.deepEqual(await snapshot(rounded), uniform);
  const external = id("layer", "add", "React", capturePage, "--parent", rounded);
  run(["layer", "code", external, "--code", 'import confetti from "canvas-confetti"; export default () => <button onClick={confetti}>Play</button>']);
  run(["screenshot", external], /bundled React.*inline CSS/i);
  await snapshot(squareChild);
  run(["layer", "flow", rounded, "horizontal"]);
  await snapshot(squareChild);
  const multiPdf = path.join(home, "multi.pdf");
  run(["export", squareChild, squareChild, "--format", "pdf", "--out", multiPdf]);
  run(["export", ...Array(257).fill(squareChild), "--format", "pdf", "--out", multiPdf], /256 PDF pages/i);
  assert.equal((await readFile(multiPdf)).subarray(0, 5).toString(), "%PDF-");
  // Slides sit far out on the board, an offset that once shrank every page and spilled onto pages of its own.
  const slides = [[1080, 1350, "Theo's agents stop when Theo does."], [600, 400, "Mixed sizes"], [1080, 1350, "Last slide"]];
  const slideIds = slides.map(([width, height, headline]) => run(["layer", "html", capturePage, "--markup",
    `<div style="width:${width}px;height:${height}px;background:#0a0a0a">` +
    `<div style="position:absolute;left:40px;top:${height - 260}px;width:${width - 80}px;font-size:110px;font-weight:800;line-height:0.9;color:#fafafa">${headline}</div>` +
    "</div>"]).data.ids[0]);
  for (const [index, slide] of slideIds.entries()) run(["layer", "move", slide, String(1200 * (index + 1)), "4800"]);
  const slidesPdf = path.join(home, "slides.pdf");
  run(["export", ...slideIds, "--format", "pdf", "--out", slidesPdf]);
  const printed = pdfPages(await readFile(slidesPdf));
  assert.equal(printed.length, slides.length, "one page per frame");
  for (const [index, [width, height, headline]] of slides.entries()) {
    const page = printed[index];
    // Chromium rounds a page to the nearest 1/300 inch.
    assert.ok(Math.abs(page.width - width) < 0.25 && Math.abs(page.height - height) < 0.25,
      `page ${index + 1} is ${page.width}×${page.height} pt, not ${width}×${height}`);
    assert.ok(Math.abs(page.largestText - 110) < 0.5, `page ${index + 1} prints its 110px headline at ${page.largestText} pt`);
    assert.ok(page.text.replace(/\s/g, "").includes(headline.replace(/\s/g, "")), `page ${index + 1} reads "${page.text}"`);
    // Skia writes a background clipped to text as a soft mask, and prints most of it as a box over the glyphs.
    assert.equal(page.masked, false, `page ${index + 1} paints its text through a mask`);
  }
  // Small soft shadows on rounded layers inside a clipped, rounded window, as on the C3 carousel.
  const shadowed = run(["layer", "html", capturePage, "--markup",
    '<div style="display:block;width:600px;height:400px;background:#e4e2dd">' +
    '<div style="position:absolute;left:40px;top:30px;display:block;width:520px;height:340px;overflow:hidden;border-radius:12px;background:#e4e2dd">' +
    '<div style="position:absolute;left:150px;top:30px;width:300px;height:56px;overflow:hidden;border-radius:15px;background:#2a2a2a;box-shadow:0 0 0 1.5px #555555, 0 6px 18px rgba(0,0,0,0.35)"></div>' +
    '<div style="position:absolute;left:110px;top:140px;display:block;width:300px;height:120px;overflow:hidden;border-radius:28px;background:#2a2a2a;box-shadow:0 12px 37px rgba(0,0,0,0.4)">' +
    '<div style="position:absolute;left:24px;top:40px;width:252px;font-size:24px;color:#fafafa">Canvas chat</div></div></div></div>']).data.ids[0];
  run(["layer", "move", shadowed, "0", "6400"]);
  const shadowPdf = path.join(home, "shadow.pdf"), shadowPng = path.join(home, "shadow.png");
  run(["export", shadowed, "--format", "pdf", "--out", shadowPdf]);
  run(["export", shadowed, "--format", "png", "--out", shadowPng]);
  const [shadowPage] = pdfPages(await readFile(shadowPdf));
  assert.ok(shadowPage.text.includes("Canvas chat"), `the shadowed card reads "${shadowPage.text}"`);
  // A blurred box-shadow written as a luminosity soft mask prints as a grey box in PDFKit.
  assert.equal(shadowPage.masked, false, "a shadow is painted through a soft mask");
  const shadowDiff = await pdfkitDifference(shadowPdf, shadowPng);
  if (shadowDiff !== null) assert.ok(shadowDiff < 0.02, `PDFKit draws the shadows ${(shadowDiff * 100).toFixed(1)}% off the PNG`);
  // Each card below is a frame of soft shadows PDFKit must draw as the PNG does.
  const cards = [];
  const card = inner => {
    const id = run(["layer", "html", capturePage, "--markup",
      `<div style="display:block;width:400px;height:300px;background:#f4f3ef">${inner}</div>`]).data.ids[0];
    run(["layer", "move", id, String(800 * cards.length), "7200"]);
    cards.push(id);
    return [id, run(["read"]).data.elements.filter(l => l.parent === id).map(l => l.id)];
  };
  const matchesPng = async (id, name, what) => {
    const pdf = path.join(home, name + ".pdf"), png = path.join(home, name + ".png");
    run(["export", id, "--format", "pdf", "--out", pdf]);
    run(["export", id, "--format", "png", "--out", png]);
    const diff = await pdfkitDifference(pdf, png);
    if (diff !== null) assert.ok(diff < 0.02, `PDFKit draws ${what} ${(diff * 100).toFixed(1)}% off the PNG`);
  };
  const soft = "box-shadow:0 20px 60px 10px rgba(0,0,0,0.7)";
  const [hiddenCard, [hidden, faded]] = card(
    `<div style="position:absolute;left:40px;top:60px;width:140px;height:120px;background:#2a2a2a;${soft}"></div>` +
    `<div style="position:absolute;left:220px;top:60px;width:140px;height:120px;background:#2a2a2a;${soft}"></div>`);
  run(["layer", "style", hidden, "display", "none"]);
  run(["layer", "style", faded, "opacity", "0%"]);
  await matchesPng(hiddenCard, "hidden", "the shadows of hidden layers");
  // CSS paints the first shadow on top: the red glow covers the sharp blue ring listed after it.
  const [orderCard] = card(
    '<div style="position:absolute;left:100px;top:90px;width:200px;height:120px;background:#ffffff;' +
    'box-shadow:0 0 6px 14px #e0201c, 0 0 0 14px #1c3fe0"></div>');
  await matchesPng(orderCard, "order", "a blurred shadow over a sharp one");
  // Two overlapping shadows on a half-opaque layer composite as one group, then take the opacity once.
  const [fadedCard] = card(
    '<div style="position:absolute;left:120px;top:90px;width:160px;height:100px;background:#ffffff;opacity:50%;' +
    'box-shadow:0 0 30px 34px #000000, 0 10px 30px 34px #000000"></div>');
  await matchesPng(fadedCard, "faded", "overlapping shadows on a half-opaque layer");
  // Exported on its own, a layer's page is its border box, so its shadow shows only in the rounded
  // corners; prepare() hides everything else in the scene, which the replacement must not inherit.
  const [, [round]] = card(
    '<div style="position:absolute;left:100px;top:50px;width:200px;height:200px;border-radius:100px;background:#2a2a2a;' +
    'box-shadow:0 0 0 1px #f4f3ef, 0 0 40px 20px #000000"></div>');
  await matchesPng(round, "round", "the corners of a directly exported shadowed layer");
  run(["page", "remove", capturePage]);
  const beforeBatch = run(["read"]);
  await writeFile(path.join(project, "batch.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64"));
  const groupFile = path.join(home, "group.html");
  await writeFile(groupFile, '<div style="display:flex;gap:8px"><span style="color:var(--batch-accent)">Inbox</span><span>3</span></div>');
  const lines = `# Every kind of edit, on the board and off it.
    size = token add "Font size" batch-size 20px
    ink = token add Color batch-accent '#112233'
    card = layer add Frame ${page} --name Card
    layer flow {card} vertical
    title = layer add Text ${page} --parent {card}
    layer text {title} "Your
order"
    layer style {title} fontSize=@{size} width=80px
    group = layer html ${page} --parent {card} --file ${JSON.stringify(groupFile)}
    layer text {group.ids.2} 4
    logo = layer media ${page} batch.png --parent {card}
    layer sizing {title} width fixed
    copy = layer duplicate {card} --offset 400,0
    layer text {copy.copies.0.idMap.title} Copied
    layer measure {card}
    page rename ${page} Batched`;
  const batchPath = path.join(home, "edits.txt");
  await writeFile(batchPath, lines);
  const checkBatch = ({ data: { ids, results } }, { data: doc }) => {
    const layer = id => doc.elements.find(l => l.id === id);
    assert.equal(results.length, 15);
    assert.equal(layer(ids.title).text, "Your\norder");
    assert.equal(layer(ids.title).style.fontSize, "@" + ids.size);
    assert.equal(layer(results[7].ids[1]).effects[0].fields.color, "@" + ids.ink);
    assert.equal(layer(results[7].ids[2]).text, "4");
    assert.equal(layer(ids.logo).parent, ids.card);
    assert.equal(layer(results[11].copies[0].idMap[ids.title]).text, "Copied");
    assert.equal(results[13].width, 375);
    assert.equal(doc.pages.find(p => p.id === page).name, "Batched");
  };
  checkBatch(run(["batch", "--file", batchPath]), run(["read"]));
  run(["undo"]);
  assert.deepEqual(run(["read"]), beforeBatch);
  run(["batch", "--edits", lines + `\nlayer html ${page} --markup '<button>Go</button>'\npage list`],
    /Edit 16 \(line 18, layer html\) failed, so none were applied: Unsupported.*button/i);
  run(["batch", "--edits", `page list\nlayer media ${page} ../projects.json`], /Edit 2 \(line 2, layer media\) failed.*attached project/i);
  assert.deepEqual(run(["read"]), beforeBatch);
  const drafted = run(["preview", "batch", "--file", batchPath]);
  checkBatch(drafted, run(["preview", "read"]));
  run(["preview", "batch", "--edits", `page rename ${page} Lost\nlayer remove gone`], /Edit 2 \(line 2, layer remove\) failed.*gone/);
  assert.equal(run(["preview", "read"]).revision, drafted.revision);
  assert.deepEqual(run(["read"]), beforeBatch);
  run(["preview", "save"]);
  run(["undo"]);
  assert.deepEqual(run(["read"]), beforeBatch);
  const beforePreview = run(["read"]);
  const heading = id("preview", "layer", "add", "Text", page, "--parent", frame);
  run(["preview", "layer", "text", heading, "Payment"]);
  run(["preview", "effect", "add", heading, "Fill"]);
  assert.equal(run(["preview", "read"]).data.elements.find(l => l.id === heading).text, "Payment");
  assert.deepEqual(run(["read"]), beforePreview);
  run(["preview", "--session", "another-agent", "cancel"], /another agent/i);
  run(["preview", "save"]);
  assert.equal(run(["read"]).data.elements.find(l => l.id === heading).text, "Payment");
  run(["undo"]);
  assert.deepEqual(run(["read"]), beforePreview);
  run(["preview", "layer", "rename", frame, "Unsaved"]);
  run(["preview", "cancel"]);
  assert.deepEqual(run(["read"]), beforePreview);
  const draftToken = id("preview", "token", "add", "Color", "draft-accent", "#445566");
  const draftPage = id("preview", "page", "add", "Draft page");
  const draftBox = id("preview", "layer", "add", "Rectangle", draftPage);
  const draftRadius = id("preview", "token", "add", "Radius", "draft-radius", "12px");
  run(["preview", "token", "apply", draftRadius, draftBox, "borderRadius"]);
  run(["preview", "token", "set", draftToken, "#665544"]);
  run(["preview", "page", "rename", draftPage, "Drafted"]);
  assert(run(["preview", "page", "list"]).data.some(p => p.name === "Drafted"));
  assert.deepEqual(run(["read"]), beforePreview);
  run(["preview", "save"]);
  const themed = run(["read"]).data;
  assert.equal(themed.tokens.find(t => t.id === draftToken).value, "#665544");
  assert.equal(themed.pages.find(p => p.id === draftPage).name, "Drafted");
  run(["undo"]);
  assert.deepEqual(run(["read"]), beforePreview);
  run(["preview", "layer", "rename", frame, "Agent"]);
  run(["layer", "rename", frame, "User"]);
  run(["layer", "rename", text, "Beside"]);
  const names = () => [frame, text].map(id => run(["read"]).data.elements.find(l => l.id === id).name);
  assert.equal(run(["preview", "layer", "info", text]).data.name, "Beside");
  // A canvas changed under the draft keeps both, and the draft's where they meet.
  run(["preview", "save"]);
  assert.deepEqual(names(), ["Agent", "Beside"]);
  run(["undo"]);
  assert.deepEqual(names(), ["User", "Beside"]);
  run(["layer", "rename", text, "Label"]);
  run(["layer", "text", text, "Continue"]);
  run(["layer", "parent", text]);
  run(["layer", "parent", text, frame]);
  run(["layer", "replace-color", frame, "#202020", "#111111"]);
  const temporary = id("layer", "add", "Rectangle", page);
  run(["layer", "remove", temporary]);
  run(["layer", "move", frame, "-5", "2"]);
  run(["layer", "nudge", frame, "3", "-2"]);
  run(["layer", "resize", frame, "375px", "812px"]);
  run(["layer", "parent", frame, frame], /inside itself/i);
  // A move to another parent leaves the layer where it is drawn, in a draft, saved, and several to a batch.
  const place = layer => run(["preview", "layer", "info", layer]).data;
  const holder = id("preview", "layer", "add", "Frame", page, "--x", "100", "--y", "100");
  const mover = id("preview", "layer", "add", "Rectangle", page, "--x", "150", "--y", "150");
  run(["preview", "layer", "parent", mover, holder]);
  assert.deepEqual([place(mover).x, place(mover).y, place(mover).parent], [50, 50, holder]);
  run(["preview", "layer", "rotate", holder, "90"]);
  run(["preview", "layer", "parent", mover]);
  // 375 by 300 about 287.5,250: the rectangle's centre, 110,90 in the frame, turns to 347.5,172.5.
  assert.deepEqual([place(mover).x, place(mover).y, place(mover).style.rotate], [287.5, 132.5, "90deg"]);
  run(["preview", "layer", "parent", mover, holder, "--x", "-7", "--y", "8.5"]);
  assert.deepEqual([place(mover).x, place(mover).y, place(mover).style.rotate], [-7, 8.5, "90deg"]);
  run(["preview", "layer", "parent", mover, holder, "--x", "7"], /--y/);
  const strip = run(["preview", "layer", "html", page, "--markup",
    '<div style="display:flex;gap:10px;padding:5px;width:300px;height:60px"><div style="width:20px;height:20px"></div><span>Some words</span></div>']).data.ids;
  run(["preview", "layer", "move", strip[0], "40", "70"]);
  run(["preview", "layer", "rotate", holder, "-90"]);
  const label = run(["preview", "layer", "measure", strip[2]]).data;
  run(["preview", "batch", "--edits", `layer parent ${strip[2]} ${holder}\nlayer parent ${strip[2]}\nlayer parent ${strip[1]} ${holder}\nlayer parent ${holder} ${strip[0]}`]);
  const loose = place(strip[2]);
  assert.ok(Math.abs(loose.x - 40 - label.x) < 0.02 && Math.abs(loose.y - 70 - label.y) < 0.02, `${loose.x},${loose.y} from ${label.x},${label.y}`);
  assert.deepEqual([place(strip[1]).x, place(strip[1]).y], [-55, -25]);
  assert.equal(place(holder).parent, strip[0]);
  // Auto shares out the room there is and has no minimum. A row that hugs first takes the size it showed.
  const packed = run(["preview", "layer", "html", page, "--markup",
    '<div style="display:flex;gap:10px;width:fit-content;height:20px"><div style="width:20px;height:20px"></div><div style="width:20px;height:20px"></div></div>']).data.ids;
  const secondX = () => run(["preview", "layer", "measure", packed[2]]).data.x;
  run(["preview", "layer", "gap", packed[0], "main", "auto"]);
  assert.deepEqual([place(packed[0]).style.width, place(packed[0]).style.gap, secondX()], ["50px", "0px", 30]);
  run(["preview", "layer", "style", packed[0], "width", "45px"]);
  assert.equal(secondX(), 25);
  run(["preview", "layer", "gap", packed[0], "main", "10"]);
  assert.equal(secondX(), 30);
  // Fixed a fraction of a pixel short, a row breaks its only text onto a second line.
  for (const words of ["Total amount", "Order summary", "Design review", "Sign in", "Payment method"]) {
    const [hugging, only] = run(["preview", "layer", "html", page, "--markup",
      `<div style="display:flex;width:fit-content;height:fit-content"><span style="width:fit-content">${words}</span></div>`]).data.ids;
    const { height } = run(["preview", "layer", "measure", only]).data;
    run(["preview", "layer", "gap", hugging, "main", "auto"]);
    assert.equal(run(["preview", "layer", "measure", only]).data.height, height, words);
  }
  const elsewhere = id("preview", "page", "add", "Elsewhere");
  const far = id("preview", "layer", "add", "Frame", elsewhere);
  for (const at of [[], ["--x", "1", "--y", "1"]]) {
    run(["preview", "layer", "parent", mover, far, ...at], /another page/i);
    run(["preview", "layer", "parent", mover, strip[2], ...at], /is a Text layer/i);
  }
  run(["preview", "cancel"]);
  const component = id("layer", "add", "React", page, "--parent", frame);
  run(["layer", "sizing", component, "height", "hug"]);
  for (const ids of [[text, component], [component, text]])
    run(["styles", ...ids], /only the open board can measure/);
  run(["layer", "remove", component]);
  const token = id("token", "add", "Radius", "Card", "12");
  run(["token", "rename", token, "Corner"]);
  const copy = id("token", "duplicate", token);
  assert.equal(run(["token", "list", "--query", "Corner"]).data.length, 2);
  run(["token", "remove", copy]);
  run(["token", "apply", token, frame, "borderRadius"]);
  run(["token", "set", token, "24"]);
  const styles = run(["styles", frame, text]).data;
  assert.equal(styles[frame]["border-top-left-radius"], "24px");
  assert.equal(styles[frame].width, "375px");
  assert.equal(styles[text]["white-space"], "pre-wrap");
  const jsx = run(["export-jsx", frame]).data.jsx;
  assert.match(jsx, /var\(--Corner\)/);
  assert.ok(jsx.includes(JSON.stringify(text)) && jsx.includes('"Continue"'));
  run(["token", "remove", token]);
  const effect = id("effect", "add", frame, "Fill");
  const file = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  await writeFile(path.join(project, "fill.png"), file);
  run(["effect", "image", frame, effect, "fill.png"]);
  const output = path.join(home, "exported.png");
  run(["fill-image", frame, "--effect", effect, "--out", output]);
  assert.deepEqual(await readFile(output), file);
  const jsxPath = path.join(home, "Frame.jsx");
  const exported = run(["export-jsx", frame, "--no-ids", "--tailwind", "--out", jsxPath]);
  assert.equal(await readFile(jsxPath, "utf8"), exported.data.jsx);
  assert.match(exported.data.jsx, /className=/);
  assert.match(exported.data.jsx, /data:image\/png/);
  assert.doesNotMatch(exported.data.jsx, / id=/);
  assert.match(run(["styles", frame]).data[frame].width, /px$/);

  assert.equal(run(["effect", "list", frame]).data[0].fields.image, "data:image/png;base64," + file.toString("base64"));

  const embedded = "data:image/png;base64," + file.toString("base64");
  const reactCard = id("layer", "add", "React", page, "--parent", frame);
  run(["layer", "code", reactCard, "--code", `export default () => <img src="${embedded}" />`]);
  run(["layer", "css", reactCard, "--css", `.card { background: url(${embedded}) }`]);
  const whole = run(["read"]);
  const onePage = run(["read", "--page", page]);
  assert.equal(onePage.revision, whole.revision);
  assert.deepEqual(onePage.partial, { page });
  assert.deepEqual(onePage.data, {
    page: whole.data.pages.find(p => p.id === page),
    layers: whole.data.elements.filter(l => l.page === page),
    tokens: whole.data.tokens,
  });
  run(["read", "--page", "missing"], /No page missing.*page list/);
  const lean = run(["read", "--no-images"]);
  assert.deepEqual(lean.partial, { omittedMedia: 3 });
  assert.deepEqual(Object.keys(lean.data).filter(key => key !== "dividers").sort(), ["layers", "pages", "tokens"]);
  assert.doesNotMatch(JSON.stringify(lean), /data:image/);
  assert.deepEqual(run(["read", "--page", page, "--no-images"]).partial, { page, omittedMedia: 3 });
  assert.equal(run(["effect", "list", frame, "--no-images"]).data[0].fields.image, "omitted image/png, 1 KB");
  const leanCard = run(["layer", "info", reactCard, "--no-images"]);
  assert.deepEqual(leanCard.partial, { omittedMedia: 2 });
  assert.match(leanCard.data.code, /this code is incomplete/);
  assert.equal(run(["layer", "info", reactCard]).data.code, `export default () => <img src="${embedded}" />`);
  run(["layer", "code", reactCard, "--code", leanCard.data.code], /embedded files are missing/);
  run(["layer", "css", reactCard, "--css", leanCard.data.css], /embedded files are missing/);
  assert.equal(run(["read"]).revision, whole.revision);

  run(["preview", "layer", "rename", reactCard, "Drafted card"]);
  const draftPart = run(["preview", "read", "--page", page, "--no-images"]);
  assert.equal(draftPart.data.layers.find(l => l.id === reactCard).name, "Drafted card");
  assert.deepEqual(draftPart.partial, { page, omittedMedia: 3 });
  assert.equal(run(["preview", "layer", "info", reactCard, "--no-images"]).partial.omittedMedia, 2);
  assert.equal(run(["preview", "effect", "list", frame, "--no-images"]).partial.omittedMedia, 1);
  run(["preview", "cancel"]);

  // Written over the file, even with its version put back, a partial read never becomes the canvas.
  const canvasFile = path.join(project, "canvases", canvas + ".canvas.json");
  const onDisk = await readFile(canvasFile);
  for (const part of [onePage.data, lean.data, { version: 1, ...onePage.data }, { version: 1, ...lean.data }]) {
    await writeFile(canvasFile, JSON.stringify(part));
    run(["read"], /Unsupported canvas format/);
    run(["layer", "add", "Frame", page], /Unsupported canvas format/);
  }
  // Half an emoji in a name or a text, as a program that cuts one leaves it.
  const halved = JSON.parse(onDisk);
  halved.pages[0].name += "\ud83d";
  const halfNamed = { ...halved.elements[0], id: "hugging", page: halved.pages[0].id, parent: null, group: undefined, path: undefined, shape: undefined, kind: "React", name: "Hug \ud83d", text: "", runs: undefined,
    code: "export default () => null", effects: [], style: { width: "fit-content", height: "10px" } };
  const cut = { ...halfNamed, id: "cut", kind: "Text", code: undefined, name: "Cut", text: "Hi \ud83d", style: { ...halfNamed.style, width: "max-content" } };
  halved.elements.push(halfNamed, cut);
  const halvedText = JSON.stringify(halved);
  await writeFile(canvasFile, halvedText);
  assert.equal(run(["read"]).data.elements.find(l => l.id === "cut").text, "Hi \ufffd");
  assert.ok(run(["page", "list"]).data[0].name.endsWith("\ufffd"));
  assert.equal(run(["layer", "find", "--text", "Hi "]).data[0].text, "Hi \ufffd");
  assert.match(run(["export-svg", "cut"]).data.markup, /Hi \ufffd/);
  assert.match(run(["export-jsx", "cut"]).data.jsx, /\{"Hi \ufffd"\}/);
  // An error quoting such a name never reached the server, which waited 30 seconds for it.
  run(["layer", "measure", "hugging"], /"Hug \ufffd" is a React layer/);
  assert.equal(await readFile(canvasFile, "utf8"), halvedText);
  await writeFile(canvasFile, onDisk);
  run(["--revision", onePage.revision, "layer", "remove", reactCard]);
  run(["effect", "set", frame, effect, "type", "Linear"]);
  const stop = id("effect", "add-stop", frame, effect, "#abc", "50%");
  const earlier = id("effect", "add-stop", frame, effect, "#fff", "20%");
  const stops = () => run(["effect", "list", frame]).data.find(e => e.id === effect).stops.map(s => s.id);
  assert.deepEqual(stops(), [earlier, stop]);
  run(["effect", "set-stop", frame, effect, stop, "#fff", "10%"]);
  assert.deepEqual(stops(), [stop, earlier]);
  run(["effect", "disable", frame, effect]);
  run(["effect", "enable", frame, effect]);
  run(["effect", "move", frame, effect, "1"]);
  run(["effect", "remove-stop", frame, effect, stop]);
  run(["effect", "remove", frame, effect]);
  run(["page", "paint", page, "#dedede", "--opacity", "80%"]);
  const temporaryPage = id("page", "add", "Temporary");
  run(["page", "remove", temporaryPage]);
  assert.equal(run(["page", "list"]).data.length, 2);
  await writeFile(path.join(project, "DESIGN.md"), "---\ncolors:\n  primary: '#667788'\n---\n");
  assert.equal(run(["token", "import", "DESIGN.md"]).data.ids.length, 1);
  assert.equal(run(["token", "import", "DESIGN.md"]).data.ids.length, 0);
  run(["token", "import", "../projects.json"], /attached project/i);
  const stroke = id("stroke", "draw", page, "[[1,2],[3,4]]");
  run(["stroke", "draw", page, "[[]]"], /unsupported/i);
  assert.deepEqual(run(["stroke", "list", page]).data[0].points, [[1,2], [3,4]]);
  run(["stroke", "erase", page, stroke]);
  const pin = id("comment", "add", page, "2", "3", "Align this");
  run(["comment", "edit", page, pin, "Move this"]);
  run(["comment", "remove", page, pin]);
  run(["undo"]);
  assert.equal(run(["comment", "list", page]).data[0].text, "Move this");
  run(["redo"]);
  assert.deepEqual(run(["comment", "list", page]).data, []);
  const layers = run(["layer", "list", "--page", page]).data;
  assert.equal(layers.find((l) => l.id === frame).style.borderRadius, "24px");
  run(["layer", "style", frame, "madeUpStyle", "12px"], /unsupported/i);
  // Restack, wrap, flip and edit several layers, first in a draft and then on the saved canvas.
  const arranged = run(["preview", "layer", "html", page, "--markup",
    '<div style="display:flex;gap:10px;padding:5px;width:400px;height:60px"><span>One</span>' +
    '<div style="width:30px;height:20px"></div><div style="width:40px;height:20px"></div><div style="width:50px;height:20px"></div></div>']).data.ids;
  const [row, word, second, third, fourth] = arranged;
  const draft = () => run(["preview", "read"]).data.elements;
  const childIds = parent => draft().filter(l => l.parent === parent).map(l => l.id);
  const measured = layer => run(["preview", "layer", "measure", layer]).data;
  run(["preview", "layer", "order", fourth, "--before", word]);
  assert.deepEqual(childIds(row), [fourth, word, second, third]);
  assert.equal(measured(fourth).x, 5);
  run(["preview", "layer", "order", fourth, "front"]);
  run(["preview", "layer", "order", fourth, "forward"]);
  assert.deepEqual(childIds(row), [word, second, third, fourth]);
  run(["preview", "layer", "order", fourth, "--after", row], /sibling/i);
  const before = [word, second, third, fourth].map(measured);
  const untouched = run(["preview", "read"]).revision;
  run(["preview", "layer", "group", word, third], /would move layers in this auto layout/i);
  assert.equal(run(["preview", "read"]).revision, untouched);
  const [wrapper] = run(["preview", "layer", "group", second, word]).data.ids;
  assert.deepEqual(childIds(row), [wrapper, third, fourth]);
  assert.deepEqual(childIds(wrapper), [word, second]);
  assert.equal(draft().find(l => l.id === wrapper).group, true);
  assert.deepEqual([third, fourth].map(measured), before.slice(2));
  const wrapped = measured(wrapper), inner = measured(second);
  assert.ok(Math.abs(wrapped.x + inner.x - before[1].x) < 0.1 && Math.abs(inner.width - 30) < 0.1);
  const [framed] = run(["preview", "layer", "frame", third, fourth]).data.ids;
  assert.equal(draft().find(l => l.id === framed).group, undefined);
  // A column that hugs keeps hugging, or its child in % would get a height to fill and push the next one down.
  const hugging = run(["preview", "layer", "html", page, "--markup", '<div style="width:300px;height:200px">' +
    '<div style="display:flex;flex-direction:column;width:100px"><div style="width:40px;height:50%"></div><div style="width:40px;height:40px"></div></div>' +
    '<div style="width:20px;height:20px"></div></div>']).data.ids;
  run(["preview", "layer", "flow", hugging[0], "free"]);
  run(["preview", "layer", "move", hugging[4], "150", "0"]);
  assert.equal(measured(hugging[2]).height, 0);
  const drawnAt = hugging.slice(1).map(measured);
  const [around] = run(["preview", "layer", "group", hugging[1], hugging[4]]).data.ids;
  assert.deepEqual(hugging.slice(1).map(measured), drawnAt);
  assert.equal(draft().find(l => l.id === hugging[1]).style.height, "fit-content");
  assert.deepEqual([measured(around).width, measured(around).height], [170, 40]);
  run(["preview", "layer", "remove", hugging[0]]);
  // The board gives a page no room, so a text there that may wrap does at every word, whatever the board's size.
  const crowd = id("layer", "add", "Text", page), aside = id("layer", "add", "Frame", page);
  const tight = id("layer", "add", "Text", page, "--parent", aside);
  for (const layer of [crowd, tight]) {
    run(["layer", "text", layer, "Several words that wrap"]);
    run(["layer", "style", layer, "width=fit-content"]);
  }
  run(["layer", "flow", aside, "horizontal"]);
  run(["layer", "style", aside, "width=fit-content", "height=fit-content"]);
  for (const [prefix, options] of [[[], []], [["preview"], []], [[], ["--viewport", "900x700", "--board-size", "600x500"]], [["preview"], ["--viewport", "900x700"]]]) {
    const ask = (...args) => run([...options, ...prefix, ...args]);
    const four = ask("layer", "measure", crowd).data;
    assert.ok(four.width < 90 && four.height > 85, JSON.stringify(four));
    for (const layer of [aside, tight]) assert.deepEqual([ask("layer", "measure", layer).data].map(b => [b.width, b.height]), [[four.width, four.height]]);
    if (!prefix.length) assert.equal(ask("styles", crowd).data[crowd].width, Number(four.width.toPrecision(6)) + "px");
    const shot = await readFile(ask("screenshot", crowd, "--out", path.join(home, "crowd.png")));
    assert.deepEqual([shot.readUInt32BE(16), shot.readUInt32BE(20)], [Math.ceil(four.width), Math.ceil(four.height)]);
  }
  assert.equal(run(["export-svg", crowd]).data.markup.match(/<tspan x="0"/g).length, 4);
  const shownWidth = Math.ceil(run(["layer", "measure", crowd]).data.width * 100) / 100 + "px";
  run(["layer", "sizing", crowd, "width", "fixed"]);
  run(["layer", "sizing", tight, "width", "hug"]);
  assert.deepEqual([crowd, tight].map(key => run(["read"]).data.elements.find(l => l.id === key).style.width), [shownWidth, "max-content"]);
  assert.ok(run(["layer", "measure", tight]).data.height < 30);
  // Units, corners and rounding come from the browser that draws the canvas.
  {
    const lined = id("layer", "add", "Frame", page), held = id("layer", "add", "Rectangle", page, "--parent", lined);
    run(["layer", "style", lined, "width=90px", "height=60px", "borderRadius=10%", "fontSize=20px"]);
    run(["layer", "style", held, "width=50%", "height=100%"]);
    run(["layer", "move", held, "0", "0"]);
    const edge = id("effect", "add", lined, "Border"), around = id("effect", "add", lined, "Outline");
    for (const [effect, key, value] of [[edge, "width", "thick"], [edge, "color", "#d04020"], [around, "width", "0.2em"], [around, "color", "color-mix(in srgb, red 50%, blue)"]]) run(["effect", "set", lined, effect, key, value]);
    const strokes = run(["export-svg", lined]).data;
    assert.match(strokes.markup, /viewBox="-4 -4 98 68"/);
    assert.match(strokes.markup, /translate\(5 5\)[^>]* width="40" height="50"/);
    assert.match(strokes.markup, /A9 6 0 0 1 [^"]*" fill="#d04020"/);
    assert.match(strokes.markup, /fill="#800080"/);
    assert.equal(strokes.warnings, undefined);
    run(["effect", "set", lined, around, "style", "auto"]);
    assert.deepEqual(run(["export-svg", lined, "--out", path.join(home, "lined.svg")]).data.warnings, ["Automatic outlines are drawn solid"]);
    run(["layer", "remove", lined]);
  }
  // A width a fraction short of the text's own would wrap it.
  for (const words of ["Several words that wrap", "Quarterly report", "It is ill in a hall"]) {
    run(["batch", "--edits", `layer text ${tight} "${words}"\nlayer sizing ${tight} width hug\nlayer sizing ${tight} width fixed`]);
    assert.ok(run(["layer", "measure", tight]).data.height < 30, words);
  }
  // The app's page is in standards mode, its tabs four spaces wide.
  const size = (text, ...style) => {
    run(["layer", "text", crowd, text]);
    run(["layer", "style", crowd, "width=max-content", ...style]);
    return run(["layer", "measure", crowd]).data;
  };
  // In a font Carbon ships, since a Mac's system font draws a tab wider than four spaces.
  const mono = "fontFamily='Geist Mono Variable'";
  assert.equal(size("\tx", mono).width, size("    x", mono).width);
  const plain = size("Title\nCaption").height;
  run(["layer", "text-range", crowd, "6", "13", '{"fontSize":"10px"}']);
  assert.equal(run(["layer", "measure", crowd]).data.height, plain);
  run(["layer", "text", crowd, "Several words that wrap"]);
  run(["layer", "style", crowd, "width=100px"]);
  assert.ok(run(["export-svg", crowd]).data.markup.match(/<tspan x="0"/g).length > 1);
  run(["layer", "style", crowd, "width=50%"]);
  assert.equal(run(["--board-size", "800x600", "layer", "measure", crowd]).data.width, 0);
  run(["layer", "remove", crowd, aside]);
  run(["preview", "layer", "style", word, second, "opacity=40%"], /use --also/);
  assert.deepEqual(run(["preview", "layer", "style", word, "--also", second, "opacity=40%", "borderRadius=3px"]).data, { ids: [word, second] });
  run(["preview", "layer", "flip", row, "horizontal"]);
  run(["preview", "layer", "flip", word, "vertical"]);
  assert.deepEqual([row, word, second].map(key => draft().find(l => l.id === key).style).map(s => [s.scale, s.opacity]),
    [["-1 1", "100%"], ["1 -1", "40%"], [undefined, "40%"]]);
  const flippedPng = await readFile(run(["preview", "screenshot", row, "--out", path.join(home, "flipped.png")]));
  run(["preview", "layer", "flip", row, "horizontal"]);
  assert.notDeepEqual(await readFile(run(["preview", "screenshot", row, "--out", path.join(home, "unflipped.png")])), flippedPng);
  run(["preview", "save"]);
  const beforeRemove = run(["read"]);
  run(["layer", "remove", word, second, "missing"], /Unknown Canvas ID/);
  assert.equal(run(["read"]).revision, beforeRemove.revision);
  assert.deepEqual(run(["layer", "remove", row, word]).data, { ids: [row, word] });
  assert.ok(!run(["read"]).data.elements.some(l => [...arranged, wrapper, framed].includes(l.id)));
  run(["undo"]);
  assert.deepEqual(run(["read"]), beforeRemove);
  run(["redo"]);
  // A batch of the same kinds of edit lands as the edits do one by one, in a draft and saved.
  const arranging = [
    ["box", ["layer", "html", page, "--markup", '<div style="display:flex;gap:4px;width:300px;height:50px"><span>One</span><span>Two</span><div style="width:20px;height:20px"></div></div>']],
    [null, ["layer", "style", "{box.ids.1}", "--also", "{box.ids.2}", "opacity=40%", "fontSize=20px"]],
    [null, ["layer", "order", "{box.ids.3}", "--before", "{box.ids.1}"]],
    [null, ["layer", "order", "{box.ids.2}", "back"]],
    ["pair", ["layer", "group", "{box.ids.1}", "{box.ids.3}"]],
    [null, ["layer", "flip", "{pair}", "horizontal"]],
    ["loose", ["layer", "add", "Rectangle", page]],
    ["other", ["layer", "shape", "Star", page, "--count", "5"]],
    ["framed", ["layer", "frame", "{loose}", "{other}"]],
    [null, ["layer", "flip", "{other}", "vertical"]],
    // Taking a group apart: its layers move out, then it goes.
    [null, ["layer", "parent", "{box.ids.1}", "{box}"]],
    [null, ["layer", "parent", "{box.ids.3}", "{box}"]],
    [null, ["layer", "remove", "{pair}", "{loose}"]],
    [null, ["layer", "rename", "{framed}", "Framed"]],
  ];
  // Fresh IDs differ from run to run, so each is written as its place in the file.
  const shape = doc => {
    const ids = [...new Set(doc.elements.flatMap(l => [l.id, ...l.effects.flatMap(e => [e.id, ...(e.stops ?? []).map(stop => stop.id)])]))];
    return ids.reduce((text, one, at) => text.replaceAll(one, "#" + at), JSON.stringify(doc));
  };
  const quote = word => "'" + word + "'";
  for (const form of [["preview"], []]) {
    const start = run(["read"]), results = {};
    for (const [name, args] of arranging) {
      const filled = args.map(word => word.replace(/^\{(\w+)(?:\.ids\.(\d))?\}$/, (_, of, at) => at ? results[of].ids[at] : results[of].id ?? results[of].ids[0]));
      const { data } = run([...form, ...filled]);
      if (name) results[name] = data;
    }
    const single = shape(run([...form, "read"]).data);
    if (form.length) run(["preview", "cancel"]);
    else for (const _ of arranging) run(["undo"]);
    assert.equal(run(["read"]).revision, start.revision);
    const text = arranging.map(([name, args]) => (name ? name + " = " : "") + args.map(quote).join(" ")).join("\n");
    const applied = run([...form, "batch", "--edits", text]).data;
    assert.equal(applied.results.length, arranging.length);
    assert.equal(shape(run([...form, "read"]).data), single);
    run([...(form.length ? ["preview", "cancel"] : ["undo"])]);
    assert.equal(run(["read"]).revision, start.revision);
  }
  // Two files that fit alone and not together stop at the second, which is never read.
  await writeFile(path.join(project, "wide.png"), Buffer.alloc(40 << 20));
  run(["batch", "--edits", `layer media ${page} wide.png\nlayer media ${page} wide.png\npage list`],
    /Edit 2 \(line 2, layer media\) failed.*too large together.*at most 78 MB/i);
  await rm(path.join(project, "wide.png"));
  const sheet = id("preview", "layer", "add", "Frame", page);
  run(["preview", "layer", "resize", sheet, "800px", "600px"]);
  const grid = id("preview", "layer", "add", "Frame", page, "--parent", sheet);
  const childId = id("preview", "layer", "add", "Rectangle", page, "--parent", grid, "--x", "-200");
  const star = id("preview", "layer", "shape", "Star", page, "--parent", grid, "--count", "7");
  const edit = (...args) => run(["preview","layer", ...args]).data;
  edit("resize", grid, "calc(50% - 10vw)", "180px");
  edit("flow", grid, "grid", "--columns", "2");
  edit("padding", grid, "all", "10px");
  edit("gap", grid, "column", "12");
  run(["preview","layer","padding",grid,"all","bad-length"], /Invalid padding/i);
  edit("sizing", childId, "width", "fill");
  edit("layout-align", grid, "start", "start");
  edit("shape-count", star, "9");
  edit("flip", star, "vertical");
  edit("rotate", star, "90");
  const sized = (...args) => run(["--viewport","1000x700","--board-size","800x600","preview", ...args]).data;
  assert.equal(sized("layer","measure",grid).width, 300);
  const box = sized("layer","measure",childId);
  assert.equal(box.x, 10);
  assert.equal(box.width, 134);
  const starBox = sized("layer","measure",star);
  assert.equal(starBox.x, 156);
  const png = path.join(home, "review.png");
  assert.equal(run(["--viewport","1000x700","--board-size","800x600","preview","screenshot", grid, "--scale", "2", "--out", png]), png);
  const header = await readFile(png);
  assert.equal(header.subarray(1, 4).toString(), "PNG");
  assert.equal(header.readUInt32BE(16), 600);
  assert.equal(header.readUInt32BE(20), 360);
  assert.match(sized("export-svg",grid).markup, /translate\(156 /);
  sized("layer","flow",grid,"free");
  assert.deepEqual(sized("layer","measure", childId), box);
  assert.deepEqual(sized("layer","measure", star), starBox);
  sized("layer","align",childId,"right");
  assert.equal(sized("layer","measure",childId).x,166);
  const svg = edit("pen",page,"M0 0 L30 15 L50 30").id;
  edit("point",svg,"split","0","0","0.5");
  assert.equal(edit("points",svg)[0].points.length,4);
  edit("point",svg,"move","0","1","8","3");
  edit("point",svg,"toggle","0","1");
  edit("point",svg,"handle-in","0","1","3","2");
  edit("point",svg,"remove","0","1");
  edit("fill-rule",svg,"evenodd");
  const pencil = edit("pencil",page,"[[3,7],[11,14],[17,27]]").id;
  assert.ok(edit("points",pencil)[0].points.length >= 2);
  edit("sizing", grid, "height", "fixed");
  edit("radius",grid,"8px");
  const shadow = id("preview","effect","add",grid,"Shadow");
  run(["preview","effect","kind",grid,shadow,"Inner shadow"]);
  edit("replace-color", grid, "#fff", "#123456");
  assert.ok(edit("colors",grid).some(e => e.value === "#123456"));
  const colorRevision = run(["preview", "read"]).revision;
  for (const value of ["invalid-css-paint", "@missing"]) {
    run(["preview", "layer", "replace-color", grid, "#123456", value], /CSS color/i);
  }
  assert.equal(run(["preview", "read"]).revision, colorRevision);
  edit("color-opacity",grid,"#123456","50");
  assert.ok(edit("colors",grid).some(e => e.value === "#12345680"));
  const paint = id("preview","effect","add",grid,"Fill");
  run(["preview","effect","opacity",grid,paint,"43"]);
  run(["preview","effect","reorder",grid,paint,"1"]);
  assert.equal(run(["preview","read"]).data.elements.find(l=>l.id===grid).effects.find(e=>e.id===paint).fields.opacity,"43%");
  const image = edit("media",page,"fill.png","--parent",grid).id;
  assert.equal(sized("layer","measure",image).width,1);
  run(["preview","layer","media",page,"../projects.json"],/attached project/i);
  run(["preview","layer","shape-count",star,"2"], /3 to 1024/i);
  const caption = edit("add","Text",page).id;
  edit("text",caption,"Canvas 123");
  edit("style",caption,"fontFamily","Geist Mono Variable");
  edit("sizing",caption,"width","hug");
  const textBox = sized("layer","measure",caption);
  assert.equal(textBox.width,96);
  assert.ok(Math.abs(textBox.height - 22.4) < 0.02);
  sized("layer","sizing",caption,"width","fixed");
  edit("style", caption, "fontSize", "2em");
  edit("resize", caption, "10em", "1px");
  assert.equal(sized("layer", "measure", caption).width, 260);
  assert.equal(run(["--board-font", "16px/1.5 sans-serif", "preview", "layer", "measure", caption]).data.width, 320);
  run(["--board-font", "invalid-font", "preview", "layer", "measure", caption], /Invalid board font/i);
  const clip = Buffer.from("GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAFiEU2bdLlNu4tTq4QVSalmU6yBbk27i1OrhBZUrmtTrIGTTbuLU6uEH0O2dVOsgdRNu4xTq4QcU7trU6yCAVDsrgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBEiYQ/gAAATYCGQ2hyb21lV0GGQ2hyb21lFlSua7yuuteBAXPFh++89RO4TvCDgQFV7oEBhoVWX1ZQOOCdsIEYuoEQU8CBAVWwkFWxgQFVuYECVbqBDVW7gQEfQ7Z1AQAAAAAAAHDngQCg66G/gQAAANACAJ0BKhgAEAAABwiFhYiZhIgBJBAXZdAfwBBn8LQA/vOk//8/M7txf1W//5h4/zDx/mHj/5g3XZAAdaGnpqXugQGloDACAJ0BKhgAEAAABwiFhYiZhIgBJBAASI9cAP7/uoMAHFO7a427i7OBALeG94EB8YHU","base64");
  await writeFile(path.join(project,"clip.webm"),clip);
  const videoId = edit("media",page,"clip.webm").id;
  const video = run(["preview","read"]).data.elements.find(l => l.id === videoId);
  assert.equal(video.kind,"Video");
  assert.equal(video.style.width,"24px");
  assert.equal(video.style.height,"16px");
  assert.match(video.poster,/^data:image\/jpeg;base64,/);
  const saved = run(["read"]);
  const committed = run(["preview","save"]).revision;
  assert.ok(run(["export-jsx",videoId]).data.jsx.includes("poster={" + JSON.stringify(video.poster) + "}"));
  const pdf = path.join(home, "frames.pdf");
  assert.equal(run(["export", grid, childId, "--format", "pdf", "--out", pdf]), pdf);
  assert.equal((await readFile(pdf)).subarray(0, 5).toString(), "%PDF-");

  assert.equal(run(["layer","measure",image]).data.width,1);
  run(["--revision",saved.revision,"layer","shape-count",star,"11"], /revision changed/i);
  run(["--revision",committed,"layer","shape-count",star,"11"]);
  assert.equal(run(["read"]).data.elements.find(l=>l.id===star).shape.count,11);
  run(["undo"]);
  assert.equal(run(["read"]).revision,committed);
  run(["undo"]);
  assert.deepEqual(run(["read"]), saved);
  // PNG decoders ignore trailing bytes. Incompressible data exercises the real save envelope.
  await writeFile(path.join(project, "large.png"), Buffer.concat([file, randomBytes(7 << 20)]));
  const imported = run(["preview", "layer", "media", page, "large.png"]);
  run(["preview", "layer", "media", page, "large.png"], /too large to save/i);
  run(["preview", "layer", "duplicate", imported.data.id], /too large to save/i);
  run(["preview", "batch", "--edits", `page list\nlayer media ${page} large.png\npage list`], /Edit 2 \(line 2, layer media\) failed.*too large to save/i);
  assert.equal(run(["preview", "layer", "measure", imported.data.id]).revision, imported.revision);
  const mediaRevision = run(["preview", "save"]).revision;
  run(["layer", "duplicate", imported.data.id], /too large to save/i);
  assert.equal(run(["layer", "measure", imported.data.id]).revision, mediaRevision);
  run(["undo"]);
  run(["view", "open"], /desktop window/i);
  run(["preview", "layer", "rename", frame, "Before move"]);
  run(["move", "designs"]);
  run(["preview", "save"], /unavailable|No such file/i);
  // No turn is running to end this draft, so it waits for an answer and follows its canvas.
  run(["--folder", "designs", "preview", "save"]);
  assert.equal(run(["--folder", "designs", "layer", "info", frame]).data.name, "Before move");
  const beforeUndo = run(["--folder", "designs", "read"]).revision;
  assert.notEqual(run(["--folder", "designs", "undo"]).revision, beforeUndo);
  assert.equal(run(["--folder", "designs", "redo"]).revision, beforeUndo);
  run(["--folder", "designs", "archive"]);
  assert.equal(run(["list", "--archived"]).canvases[0].name, canvas);
  run(["--folder", "designs", "restore"]);
  run(["--folder", "designs", "undo"], /No matching CLI edit/i);
  assert.equal(run(["--folder", "designs", "read"]).data.elements.length, 2);
  console.log(count + " Canvas CLI calls passed on an isolated server.");
} finally {
  await stopChild(child, "The test server");
  await rm(home, { recursive: true, force: true });
}
