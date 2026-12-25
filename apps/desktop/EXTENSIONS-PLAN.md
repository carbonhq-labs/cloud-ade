# Browser extensions

Part 3 of #149: Chrome Web Store extensions in Carbon's browser. Mac first. Steps 1 to 4 are built; step 5 needs real accounts in the app. The rules to keep are in [docs/browser.md](docs/browser.md).

## What was tested

CEF 154.0.34, windowless Alloy tabs, extensions unpacked from the Web Store's own packages, 24 December 2026.

| Extension | Loads and starts | Does its job |
|---|---|---|
| uBlock Origin Lite 2026.1223 | yes | Four tracker scripts blocked; all four loaded without it. Its popup works once `tabs.query` is answered. |
| Bitwarden 2026.11.2 | yes | Popup draws its first screen. Signing in and filling not tested: that needs an account. |
| 1Password 8.12.50 | yes | Popup draws its lock screen. Finds no desktop app until its native messaging file is copied over. Signing in not tested. |
| React DevTools 8.0.1 | yes | Its hook is in the page. The panel inside Developer Tools not tested: that opens a window. |

Also installed and started, with nothing further tried: Dark Reader, Grammarly, Tampermonkey, Vimium, Google Translate, Honey, AdBlock, Adblock Plus, Loom, MetaMask, and the other password managers Carbon knows (LastPass, Dashlane, NordPass, Proton Pass, Keeper, Enpass, KeePassXC, RoboForm, iCloud Passwords).

| Chromium feature | In an Alloy tab |
|---|---|
| Content scripts, `declarativeNetRequest`, `webRequest`, `webNavigation`, storage, `contextMenus.create` | work |
| `tabs.get`, `tabs.update`, `tabs.sendMessage`, `scripting.*`, per-tab badge | work, given a tab's id |
| `tabs.query`, `windows.getAll` | answer nothing |
| `tabs.getCurrent` | freezes the extension's page until it runs out of memory, so the shim never lets it through; a message's `sender.tab.id` says the same |
| `permissions.request` | refused, "Could not find an active window", so optional permissions are never granted |
| `chrome://extensions` | blocked |
| `tabs.onCreated`, `onUpdated`, `onActivated` | never fire |
| `tabs.create`, `windows.create` | not allowed to run: they could open a real Chrome window |
| `Extensions.triggerAction` (press an extension's button) | hangs the browser, so the shim fires `action.onClicked` itself; `activeTab` is then never granted |
| Storage across launches | kept, as long as the extension has the same id |

## What was decided

- An **Add to Carbon** button on Web Store pages, with what the extension can access shown before confirming. Settings lists what is installed.
- One puzzle button in the toolbar with the list. No pins.
- Installing a password manager asks once whether Carbon should stop its own offers to save and fill. If so, the vault stays for the key button and for agents. Carbon cannot quieten the extension's offers, so it does not claim to.

Taken without asking: agents cannot open an extension's pages, since a password manager's popup is one. Clearing browsing data keeps extensions installed and resets their data, which lives in the profile.

## How it works

1. **The shared profile becomes Chromium's main one**, because a live install reaches only that. `Settings::cache_path` alone puts it in `Default` whatever path it names, which signed everyone out; `--profile-directory=<name>` is what picks the folder (measured, upgrade and downgrade both keep sign-ins). After a clear, tabs run on a new profile that is not the main one, so installing waits for a restart until then.
2. **Installs go over `--remote-debugging-pipe`**, held inside the process, with `Extensions.loadUnpacked` and `Extensions.uninstall`. A tab's own DevTools channel answers "Method not available". Two conditions: `--disable-blink-features=AutomationControlled`, or every site sees `navigator.webdriver`; and the pipe is fixed at file descriptors 3 and 4, so `main` must reserve them before anything else opens a file, and no child may inherit them. Where they cannot be had, extensions are off for that run.
3. **Chromium forgets extensions at exit.** Every launch passes the enabled ones to `--load-extension`.
4. **Packages** come from Google's update address as CRX3. Check the signature, and that the signer's key hashes to the id asked for. Write that key into the manifest, or the id changes and the storage is lost. Refuse absolute paths, `..`, symlinks and oversized archives.
5. **A bridge extension of Carbon's own** knows the tabs. `chrome.debugger.getTargets()` pairs each `tabId` with a target id, which is the main frame id Carbon reads over CDP, so the match is exact even for two tabs on one address. Carbon talks to its worker over the pipe: `Runtime.addBinding` one way, `Runtime.evaluate` the other, and the attached session keeps the worker awake. `chrome.management.setEnabled` from there turns an extension on and off with its data kept.
6. **A shim runs first in every extension's worker and pages.** It answers `tabs.query` and `windows.*` from the bridge, sends the missing tab events, and turns `tabs.create`, `windows.create` and `openOptionsPage` into Carbon tabs. A classic worker gets a wrapper using `importScripts`, a module worker one using `import`.
7. **A popup is a native view** under the puzzle button, sized to its content.

## Order

1. Main profile, pipe, launch switch, package install and update, with a list in Settings.
2. Bridge and shim.
3. Puzzle button, popups, and the choice between password managers.
4. The Web Store button and its access prompt.
5. Check with real accounts, in the app: Bitwarden, 1Password with its desktop app, and the React panel.
