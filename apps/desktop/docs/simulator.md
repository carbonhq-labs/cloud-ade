# The iOS simulator

**Each thread has a simulator of its own, and an Atom has one across its chats.** The Simulator tab shows it, `carbon simulator` drives it, and both act on the same screen. No Apple window ever opens. Code: [simulator/](../src-tauri/src/simulator), [components/simulator/](../src/components/simulator), [lib/simulator.ts](../src/lib/simulator.ts). It needs Xcode and runs on the Mac that holds the thread, so a remote Mac's thread shows that Mac's simulator.

## The engine

**One process per running simulator: Carbon's own binary as `--simulator-engine <udid>`** ([engine.rs](../src-tauri/src/simulator/engine.rs), [native/](../src-tauri/src/simulator/native)). The Objective-C is adapted from serve-sim and calls Apple's private CoreSimulator and SimulatorKit, loaded at run time from the Xcode in use. A crash in there, or a new Xcode that moves something, costs one simulator and not the server. JSON lines go down its stdin; frames, events and replies come back as length, tag, payload.

- `main.rs` and `carbon_serve.rs` read the argument before anything else, since the engine takes the main thread.
- **Capture is idle until somebody watches**, and a delta is dropped while the reader is behind, never a key frame.
- **The screen never turns.** Video, touches and edges are always in the frame of a phone held upright. The pane turns the picture with CSS and maps the pointer back (`toPanel` in [simulatorInput.ts](../src/lib/simulatorInput.ts)); `act.rs` does the same for an agent. Stills come out already turned.
- **A touch that starts at the foot carries the phone's physical edge**, or iOS scrolls the app instead of going Home. The codes are 1 top, 2 left, 3 bottom, 4 right, so the foot is 3 upright and 4 or 2 sideways. Measured; Apple documents none of it.
- **Xcode 26 dropped the Home button's own message.** Home opens SpringBoard, and on SpringBoard swipes back to its first page.
- Text goes in as key strokes where a US keyboard has them, and through the pasteboard otherwise or past 400 characters, since each key takes about 12ms. The first key also makes the simulator use its hardware keyboard, so the software one hides; More → Show or hide the keyboard brings it back.
- **The screen reader hangs if asked too soon after a boot**, later than `bootstatus` says the phone is up, and a new engine does not cure it. `look` restarts `com.apple.CoreSimulator.bridge` in the phone after 8 seconds without an answer.

**After an Xcode update, check on a real one**: the picture, a tap, typing, rotate, the Home swipe held each way, `snapshot`. The private names are looked up at run time, so a change shows up as an error or as nothing happening, never at compile time.

## Devices

- **Carbon's devices are recorded in `simulators.json`, keyed by owner**: the session id, or `atom:<folder>`. Only what is in that file is ever shut down or deleted, so the reader's own devices are never touched.
- **A new device is a clone of the one picked for the project**, which brings its apps and sign-ins, and a clean iPhone where none was picked. `simctl clone` wants the source shut down, so Carbon says so rather than shutting the reader's device down itself.
- **At most four run at once.** A fifth shuts the least recently used one that nobody watches and nothing runs on. If all are in use it starts anyway.
- **Fifteen minutes with no viewer and no command shuts one down.** Its apps and data stay.
- Settle and delete remove the device. `sweep` catches what those missed, once a minute after start and every ten after, and shuts down any left on with no engine, which is what a server that died leaves. `state` reads the device back from the file after a restart, or the pane would replace it without asking. An Atom's device goes when the Atom's folder does.
- `CARBON_SIMULATOR_SET` moves everything to another device set. **Test with it**, or a scratch server's devices land among the reader's.

## Run

[run.rs](../src-tauri/src/simulator/run.rs) looks four folders deep for apps, asks which one where there are several, and remembers the pick per project.

| App | What runs |
| --- | --- |
| Xcode project or workspace | `xcodebuild`, with derived data under `simulators/<owner>/build`; `xcodegen` or `pod install` first where the project needs it |
| Expo with no native code of its own | Expo Go, downloaded once per SDK, and a Metro server on a free port |
| Expo with native code, React Native | The native build, then Metro |

- **After the first Run, every turn that changed files runs the app again.** `session.rs` tells it at `turn_completed`. A JavaScript-only change starts no native build, since Metro has already reloaded it. A turn that ends mid-build marks that build stale and starts another. A folder without git is not run again, since nothing there says whether a turn changed files. Stop turns this off until the next Run.
- **An agent's `run` needs `auto` or `bypassPermissions`** (`check_build` in [orchestration.rs](../src-tauri/src/orchestration.rs)). `carbon` is allowed without a card in every mode, and a build runs the checkout's code on the Mac. The mode is the caller's own, not that of the session named by `--session`, and it travels with a command forwarded to another machine.
- **A child is killed by process group.** `npx` and `xcodebuild` leave the work to processes of their own.
- A build failure shows the compiler's own lines. The whole log stays in `build.log`, the app's output in `app.log`.

## The pane

- **Opening the tab boots nothing, and neither does a viewer connecting** (`attach`). A viewer reconnects by itself when its video ends, so one that booted the device undid Shut down 250ms later. Start, Run and the agent's commands are what boot it.
- **A video over a network is pinged every 15 seconds and ended after 45 of silence**, as the main connection is, and the pane connects again whenever its server comes back.
- **Video is `/simulator`, a WebSocket of its own**, never the command socket, where a frame would hold up every reply. The first line carries the token, session, `h264` or `jpeg`, and `far` for a slow link. The app opens it from Rust ([bridge.rs](../src-tauri/src/simulator/bridge.rs)), so a server's address and token never reach the webview, and passes frames over a Tauri channel.
- H.264 goes through WebCodecs to a canvas, and JPEG where the webview has no decoder.
- **Ask works on a still**, since live pixels would move under the marks. `simulator_still` answers the picture and its elements together, and a click finds the smallest one under it. The overlay is the browser's own ([askOverlay.js](../src/lib/askOverlay.js)), and the notes land in the composer as the same annotations.
- The tab is offered where the thread's machine is a Mac (`canSimulate`): `ServerInfo.os` for a remote one.

## The command

`carbon simulator` is `Request::Simulator` in [simulator.rs](../../../crates/carbon-proto/src/simulator.rs), from protocol 45; [act.rs](../src-tauri/src/simulator/act.rs) answers it. `snapshot` reads the accessibility tree into numbered refs. A tap by words tries a whole label before part of one and takes the first, so two controls that say the same need a ref. Every harness's instructions carry an iOS simulator section, and so does the skill: change the grammar and change all of them.

[simulator.html](../demo/simulator.html) mounts the pane in every state, faked or on a real scratch server; see [demos](demos.md).
