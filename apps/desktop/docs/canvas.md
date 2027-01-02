# Canvas

**Design is the canvas editor** (#329). It lives in `apps/canvas/`, compiles to WebAssembly and draws with WebGPU. Carbon owns the file, the library and the chat beside the board. See [third-party licenses](../../canvas/ATTRIBUTIONS.md) for the editor’s origins.

## Who runs what

- **`carbon-canvas` (`apps/canvas/crates/carbon-canvas`) serves every open canvas**, one process per Carbon server, started by the first canvas ([canvas_host.rs](../src-tauri/src/canvas_host.rs)). It takes a JSON object a line on stdin and answers on stdout. Its stdin closing is what tells it to save and end, so it is **never killed**, and it sits in a process group of its own.
- **`program()` finds it beside the server's own executable**, or, in a debug build, takes the newest of that and `apps/canvas/target/{release,debug}`. `CARBON_CANVAS_BIN` overrides both. `pnpm tauri dev` builds it beside the app.
- **The web bundle is committed** (`crates/design-server/web`), since building it wants a wasm toolchain and minutes. After a change under `apps/web-editor`, `apps/design`, `design-web` or anything they use, run `bash apps/canvas/scripts/build-web.sh`, then build `carbon-canvas` again, which embeds it. A change that skips this shows nowhere and fails nowhere.
- **Rune is not vendored.** `scripts/rune.sh` checks out the pinned commit into `apps/canvas/.rune`, and nothing in that workspace builds before it has.
- **Nothing goes through Design's cloud.** Sharing, relay and hosted designs are refused in `REFUSED` and not drawn. Keep it so: a canvas is the reader's file.

## The page

[CanvasEditor.tsx](../src/components/canvases/CanvasEditor.tsx) is an iframe on `http://127.0.0.1:<port>/design/<id>`. The token rides the fragment, which no request carries.

- **It must be a loopback address**: WebKit gives `navigator.gpu` to a secure context alone. So a canvas on another machine is reached through `canvas_editor_port`, a port on this one that the app forwards to that server's `/canvas-editor/<port>/…` route.
- **WebGPU needs macOS 26 in the web view.** Without it the editor says so in words and the rest of Carbon works.
- **Ports are kept in `ports.json` across restarts**, since the web view caches the program (11 MB) by address.
- Messages to the frame: `look` (Carbon's colours, light or dark), `chords` (the app's shortcuts, which the frame hands back rather than using), `focus`, `shown`, `command` (a press in Carbon's bar). From it: `ready`, `failed`, `lost`, `key`, `focus`, `selection`, `board`, `bar`, `download`, `link`. Every one is checked for its source window and origin.
- **The last three canvases looked at stay loaded behind their tabs** (`useKeptTabs` in [CanvasLibrary.tsx](../src/components/canvases/CanvasLibrary.tsx)), since loading one takes a second and holding one takes 150 to 750MB. A hidden one keeps its size and stands outside the view (`shown`), where the editor stops drawing. It is told `shown: false`, and then says nothing to agents about its selection. The dashboard is hidden rather than taken down, and `visit` resets it, never a `key`. **Moving an iframe in the DOM reloads it**, so the kept ones stay in the order of the tabs.
- **`ready` is said once**, after the first frame drawn where the camera belongs (`uncover` in `web.rs`); the frame before it shows the board at 100%. The app keeps the page covered until then, since WebKit paints a new frame white. Said on every frame, it was answered with the colours each time, and the two went round for ever.
- `board` is where the canvas lies between Design's panels. The composer sits at its lower right, **level with the tool bar**. It says how wide it stands (`CanvasChatWidth`), which goes to the editor as the command `chat:<px>`, and in the address before its first frame, and the tool bar slides left just enough to clear it (`make_room` in [editor_view.rs](../../canvas/apps/design/src/editor_view.rs)). On a board under 722px the open card goes above the bar instead, since both do not fit; `TOOLS` in [CanvasEditor.tsx](../src/components/canvases/CanvasEditor.tsx) and `BAR` in `make_room` are the bar's width, said twice.
- **WebKit lets no script focus the drawing until the reader has done something in the frame.** After a press in Carbon's bar the frame has the keyboard and nothing in it does, so `boot.js` passes that first key on.

**The editor draws no top bar inside Carbon.** `bar` says what one would hold ([bar.rs](../../canvas/apps/design/src/web/bar.rs)): whether the layers show, the page button, the saving status and the File menu. [CanvasBar.tsx](../src/components/canvases/CanvasBar.tsx) draws it in the app's top rail through `CanvasRailSlot`, and a press goes back as `command`. A host with no rail of its own, like a chat's Design tab, an Atom's or a shared canvas, gets the same controls in a row above the board.

- **Toggle sidebar shows and hides the layers while a canvas is open**, and leaves the library's own sidebar as it was. ⌘B in the editor is Bold on text and the same toggle everywhere else (`dispatch.rs`); a rebound chord goes through `canvasChords`.
- **The board fills the page and the panels stand flush beside it** (`PAD`, `SEAM` in `sidebars.rs`, by `crate::LINKED`). Their colour is the page's `background`, which `canvasLook` computes as the app's sidebar. They resize from the hairline, with no handle drawn, and a double-click there puts the width back.

**Ask is the browser's overlay, laid over the board in the app's own page** ([CanvasAsk.tsx](../src/components/canvases/CanvasAsk.tsx), [askOverlay.js](../src/lib/askOverlay.js)). Its button and key **A** are the editor's ([ask.rs](../../canvas/apps/design/src/ask.rs)), shown only where a `CanvasAskTarget` names a chat to take the notes, so a shared canvas has none. The button sends `ask`; the app answers `ask:on` and the editor hides its tool bar and zoom, which the overlay would cover.

- The overlay has to know at once what is under the pointer and can't ask a page of another origin. So while Ask is on the editor sends `layers`, every layer's box in paint order with the part its frames let through, again on each new layout, and `camera` each time the board moves. `layerAt` in [canvasAsk.ts](../src/lib/canvasAsk.ts) finds the layer.
- The overlay takes the pointer, so it hands scrolls and zooms on as `wheel`, which the frame replays on its own canvas. WebKit reports a trackpad pinch as gesture events, which `pinchTurn` turns into the Ctrl + wheel the editor zooms by. A pinch zooms about `Editor::pointer`, never the event's own point: when that same pointer move changes the hover, Rune reads the point off elements that have moved, and the board jumped.
- A note's picture is drawn by `carbon-canvas` (`POST /design/<id>/region`), not read off the screen: a page can't read its WebGPU canvas back, and this one has no selection outlines on it. It shows the saved document, so an edit made in the last instant can be missing.
- Notes not sent yet are kept by canvas and chat outside the component, since a tab switch takes the overlay down.
- Its bar stands where the editor's tool bar was and looks like it. Passing `icons` turns that look on, so Ask in the browser and the simulator keep their own. The overlay's host resets every property, so it takes `color-scheme` back, or each `light-dark()` colour in it is the light one.

**A side panel goes under the board where the two don't fit** (`stacks` in [sidebars.rs](../../canvas/apps/design/src/editor_view/sidebars.rs)), which is what a chat's Design tab shows at its usual width. Beside it, the panel cut the toolbar off.

### Drawing

**A path made only of circles is drawn a dot at a time** ([dots.rs](../../canvas/crates/design-render/src/paint/dots.rs)), since Rune cuts a fill into triangles, two dozen to a circle. A halftone of 5,506 dots was 131,000 of them, and panning took 650ms a frame, against 4ms and 9ms on the GPU now. Any other shape still costs its triangles on the GPU, cut once and kept (`Area`): 4,500 stars in one path are fine. Path data rounded to two decimals leaves half circles a hair off, which `ROUNDED` allows for; without it the largest halftone quietly falls back to triangles.

**A shader's program reaches WebKit without `@diagnostic(off, derivative_uniformity)`** (`shader` in [design-web](../../canvas/crates/design-web/src/lib.rs)). Chromium needs the attribute on every function; WebKit refuses the whole program for it, and Rune then draws the box with nothing in it. The Shaders tab stood empty but for its names, and a shader on the board was invisible. The only trace is in the frame's console.

### Fonts

**A page cannot see the fonts installed on the computer**, so the board would draw Baskerville as a sans while an agent's screenshot, made by the engine, drew it right. The engine lists its machine's families (`/fonts`) and serves their files, and the page fetches one the first time a design names it ([installed.rs](../../canvas/crates/design-render/src/fonts/installed.rs)). On another machine's canvas they are that machine's fonts.

- **`system-ui` and `monospace` draw in the system's own fonts**, on the board and in the engine alike (`installed::generic`), since most canvases from before Design are set in `system-ui`. `sans-serif` is Inter everywhere. In a page `Family::Sans` is the interface's own face, so a design never asks for it there.
- **A font fetched with no character range replaces its family's other files**, and the last to arrive wins: upright text drew in italics. Hence the full range on each.
- Carbon Sans is bundled beside Design's own faces, and `Geist Mono Variable`, the name an npm package gives, finds `Geist Mono`.
- **A font that arrives lays the board out again** (`assets_arrived`), and measured sizes are kept per font set. Miss either and a heading measured in the fallback wraps for good.
- Small vector icons look rough when zoomed out: Rune smooths each triangle by itself, so parts thinner than a pixel break up. Pictures and text do not.

## The file

`canvases/[folder/]<name>.canvas.json`, `{"version":2,"document","comments","grids","assets","pictures"}`. [file.rs](../../canvas/crates/carbon-canvas/src/file.rs) is its only writer, apart from the blank canvas in `canvas_library.rs`, and a test holds the two together.

- **Three lines an entry**: its id, the rest, the closing brace, with the comma leading the next. So one changed layer is one line in a diff, and Git merges edits of two neighbours.
- The name is the file's. The design id and edit time are left out, since they would change the file with nothing drawn differently.
- [The compatibility reader](../../canvas/crates/design-model/src/legacy.rs) maps older editor attributes and material properties to their Design names in memory. An edit writes those names back. Text, URLs and custom attributes stay as written.
- **The file is what lasts.** Design works on a library (SQLite) built from it at each open and thrown away after, so undo ends with the canvas closing. A canvas nobody uses for ten minutes closes.
- **Both ways at once**: edits are written 250ms after they pause, 1.5s at the latest, and the file is looked at every 500ms. A file changed from outside is joined to what the board holds, three ways; where both changed one field, **the file wins**. A file that no longer reads is left alone and named in `lost`; what the board held goes to `conflicts/`. **Reading the board and replacing it is one step no edit can enter** (`Db::alone`), and a file that changed just before it is written is read again first. A file under 2.5s old is told apart by its contents, since two quick writes can carry one time. Each gap lost an edit with nothing said. An agent's edit caught by such a change is answered `stale`, and it draws again.
- `MOVING` is held while a file moves, so a canvas is never opened at a path it is about to leave. A rename, move or archive closes the canvas first and `canvas_file` tells the windows where it went.

`<CARBON_HOME>/canvas/` holds all of the above: `open/` (thrown away at start), `ports.json`, `thumbnails/`, `conflicts/`, `originals/`, `shared/`.

## Canvases from before Design

A file with an `elements` list is version 1. `carbon-canvas` answers `legacy`, and the server converts it in QuickJS ([canvas_convert.rs](../src-tauri/src/canvas_convert.rs), from [convert.ts](../src/canvasConvert/convert.ts)) and asks again. **Rebuild with `node scripts/bundle-canvas-convert.mjs` after touching either `canvasConvert/` or `apps/cloud/canvas/`**; `--check` fails where that was forgotten.

- **Opening changes nothing on disk.** The first edit writes the new form, and copies the old bytes to `originals/` before it.
- Not everything has a counterpart: React layers become empty boxes, videos their still picture, a conic fill on a vector one colour.
- An older Carbon cannot open a file once it is in the new form.

`apps/cloud/canvas/` keeps the old model, which the converter reads and the service still checks old shared canvases with.

## Agents

`carbon canvas tool NAME '{…}'` runs one of Design's own tools on the file, `tools` lists them and `guide` teaches them ([apps/cli/guide](../../cli/guide)). Protocol **v53**: older commands (`layer`, `preview`, `page`…) are gone and an older half refuses in words.

- **An agent's edit is live and saved.** No draft, Keep or Discard: ⌘Z is the way back, and Git the way further back.
- Design's own undo covers a person's edits alone, so this is ours: the library keeps what takes back each agent edit (`agent_inverse`), the stream sends it as `undo`, and the board makes it a step of its own undo. A board opened later gets the agent edits nothing else has followed, 50 at most. A change that came in through the file has no step.
- The canvas is the one the command names, never one the agent puts in the arguments.
- Every tool call flushes the file, since the agent reads or commits it next.

## Shared canvases

The service keeps the text and everyone who has one open draws on it at once ([live.md](live.md#canvases)). The service takes only a canvas version it knows, so **deploy `apps/cloud` before an app that writes a new one**.

`carbon canvas --workspace` runs the same tools on one, by title or id. It waits until this copy is what the others have, and they see the agent under its own name.

Design's **Workspace** level lists them ([WorkspaceCanvases.tsx](../src/components/canvases/WorkspaceCanvases.tsx), [pages.md](pages.md#personal-and-workspace)). A card's picture is drawn here from the text, through `canvas_picture`. Moving one out asks for a project, since a Personal canvas is a file in one.

## Shipping it

`carbon-canvas` travels with every server: `externalBin` on the Mac and Linux (`cli-sidecar.sh`, `linux-packaging/build-cli.sh`), `windows/bundle.json`, and the `cli-v*` archive beside `carbon-serve`. **A new way of packaging a server has to bring it**, or canvases answer "missing from this installation" there and nothing else breaks. `carbon-canvas --licenses` prints the licences of all that is inside it, which is how they ship.
