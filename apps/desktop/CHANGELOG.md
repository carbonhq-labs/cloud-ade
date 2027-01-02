# Changelog

What each release changed, newest first, in terms of what you'd notice using it.
The release job reads the matching section into the GitHub release notes, and
carbonhq.com/changelog and the app's Settings → Changelog are built from this
file, so it is what a release says about itself — not a second description of
it. GitHub's generated commit list is appended below it.

Format, which the site's parser ([changelog-parse.ts](../web/src/lib/changelog-parse.ts))
reads:

- `## <version> · <date> · notify` — date is `YYYY-MM-DD`. `notify` raises a
  card in the app for people who update to it; leave it off and the release is
  listed quietly. Date a beta when it is published so it appears on the website;
  undated betas stay in the app's beta channel. Add `· beta` for a prerelease with a plain version number.
- `## Unreleased` holds changes made after the latest installer was built. It
  stays out of the website and app feed until those changes have a release.
- `### New`, `### Improved`, `### Fixed`. Any other heading reaches GitHub
  only.
- `- **Title.** Description.` or a plain one-liner.
- An image or video goes on its own line, indented under its item:
  `![](changelog/servers.mp4)`. The file lives in `apps/web/public/changelog/`
  and is served by carbonhq.com.
- An item that shipped a roadmap card names it on its own line, indented under
  the item: `[voters](https://carbonhq.sh/roadmap#<card>)`, where `<card>` is
  the card's `art` in `apps/web/src/app/roadmap/items.ts`. `pnpm credits`
  writes the count in: `[42 voters](…)`. A line with no count shows nothing.
- `### Contributors` closes a release with one line of names, comma-separated.
  `@login` is a GitHub account; anything else is a plain name, for someone
  credited by hand. `pnpm credits` adds the release's git authors and keeps
  every name already there. It reaches GitHub only, never the site or the app.
- Run `pnpm credits [version]` from `apps/desktop` before tagging. It reads the
  roadmap's vote store from `apps/web/.env.local` (`vercel env pull`) and
  freezes the counts here.

## Unreleased

### New

- **An Inbox above your profile.** It gathers the threads that finished or need you, and what teammates in your Cloud workspace sent you: Board mentions, issues assigned to you and changes to issues you created. Click a row to open it. A desktop notification tells you when something arrives while Carbon is in the background.

### Improved

- **Carbon stays quiet in the background on Windows.** Creating a worktree or installing packages no longer keeps a processor core busy, and unchanged shared Atom files are no longer read again every few seconds.

### Fixed

- Skill sync no longer misses the second of two quick edits to a skill.
- **A browser tab you left stops using your Mac’s processor.** In the built-in browser, a tab you have not looked at for about 30 seconds stops drawing, and shows its last picture for a moment when you come back. Tabs playing sound or video, in a call, downloading or used by an agent carry on.

## 0.1.9 · 2026-12-28

### New

- **A new canvas editor.** Design draws canvases on the graphics card, so boards stay sharp when you zoom in and large ones move smoothly. On a Mac it needs macOS 26.
- **Shaders and components on the canvas.** Add an animated shader from the sidebar, and turn a layer into a component you can reuse.

### Improved

- **Your canvases convert when you edit them.** Opening one changes nothing. The first edit saves it in the new format and keeps a copy of the original in `~/.carbon/canvas/originals`. Older versions of Carbon can't open a converted canvas. React layers become empty boxes and videos become still pictures.
- **Agent edits land on the board right away.** There are no drafts to keep or discard. Undo takes an agent's edit back.
- **New canvas commands for agents.** They now design with `carbon canvas tools` and `carbon canvas tool`, which replace the old editing commands. You can still paste layers from Figma, but importing a Figma link is gone.
- **Carbon for Mac now needs Apple silicon.** 0.1.8 is the last version for Intel Macs. It keeps working there but gets no more updates, and you can still get it from the [download page](https://carbonhq.sh/download).

### Fixed

- The context ring measures Claude Code threads against the limit they compact at, not the model's full window.
- Carbon keeps offering an update it has already downloaded, instead of saying it's up to date until you quit.
- Numbered options in a reply no longer link to unrelated pull requests.
- A long list of dev servers scrolls inside the browser's new tab page and no longer covers the address bar.
- Setup no longer offers the Agoragentic agent, whose package was withdrawn.

### Contributors

@matthieu-pm

## 0.1.8 · 2026-12-27

### New

- **Usage beyond 30 days.** Settings → Usage can show the last 90 days, the last 12 months or all time. Long ranges group their bars by week or month.
- **Runs outside Carbon in Usage.** Claude Code and Codex runs you start in a terminal show up too, with their models, if you let Carbon read those agents' records in Settings → Accounts.

### Improved

- **Deleted threads keep their usage.** Dates, models and token counts stay on your device, without the thread's title, folder or messages. Threads you deleted before this update don't come back.
- **Prices for Opus 5.6 and Sonnet 5.6.** Usage now estimates what they cost.
- **Steadier canvas previews.** As you pan and zoom, frames on screen load first and keep their old picture until the new one is ready.

### Fixed

- **Security updates.** Carbon now uses patched versions of many packages it's built on.

### Contributors

@matthieu-pm

## 0.1.7 · 2026-12-27

### New

- **Interactive previews in chat.** Agents can put a chart, calculator or mockup right in a reply. Inspect the HTML, export it or save an editable copy to Pages. Fork a chat and its previews stay with it, even if you delete the original.
- **Diagrams and equations.** Zoom in on Mermaid diagrams, read typeset math and preview SVG images and Markdown in chat.

### Improved

- **Smoother canvas navigation.** Carbon prepares previews of the frames you're moving toward as you pan and zoom. At a distance, large boards use smaller previews.
- **Streaming replies.** New words fade in as they arrive. With Reduce Motion on, they appear immediately.

### Contributors

@matthieu-pm

## 0.1.6 · 2026-12-26

### New

- **iOS Simulator beside the chat.** On a Mac with Xcode, threads and Atoms get a Simulator tab with a live iPhone you can tap, scroll and type on. **Run** builds your Xcode, Expo or React Native app and runs it again after each turn that changed files. Agents use the same simulator with `carbon simulator`.
- **The browser remembers you.** Sign in to a site once and every thread stays signed in, also after a restart. You sign in once more after this update.
- **Passwords and extensions in the browser, on the Mac.** Carbon offers to save passwords, fills them when you click, and imports them from Chrome, Arc, Brave, Edge, Vivaldi or Chromium. Extensions install from the Chrome Web Store.
- **144 more integrations.** Settings → Integrations lists services your agents can connect to, by category and with search.
- **React components on the canvas.** They run on the board again. Double-click one to use it, and see its errors on the layer.
- **Agent drafts you can keep or discard.** An unfinished canvas draft waits on the board, even after a restart. You can edit everything the draft doesn't touch meanwhile.
- **More ways to edit a canvas.** Copy, cut and paste layers across canvases, ⌥-drag to duplicate, resize or spread several at once, flip, lock, rename, search and zoom to the selection. Right-click a layer for a menu.
- **Continue with another agent.** When a login expires or work stops, pick another agent and model and carry on in the same thread and folder.
- **Thread settings that work.** Settings → Threads can add your rules to titles, rewrite a title as the work changes, archive idle threads, and limit how many crew members run.
- **Atoms manage their own routines.** Ask an Atom to check something every morning and it sets that up from the chat.
- **Project icons.** Change a project's icon and color, or upload an image, in Settings → Projects.

### Improved

- The background server no longer uses CPU while nothing runs, and long chats, Git reads and usage pages do far less work.
- A Claude Code agent nobody has used for an hour is stopped to free memory. Your next prompt brings it back where it was.
- Deleting a thread no longer waits for its worktree to be removed.
- Canvas files are 38% smaller, and two branches that edit neighboring layers can merge.
- Agents can edit canvases of 24 MB and more, change several layers in one step, and undo per canvas.
- PNG, PDF and SVG exports show strokes, shadows, borders and outlines that reach past a layer's edge.
- Figma imports keep layers, strokes, spacing and blurs where Figma has them.
- Git and pull request settings reach threads on other servers and threads started from a canvas.
- Any thread, Atom or crew member can message any other.
- Automations open on their own page with a table of runs.
- Pairing an iPhone is one press from Settings → Devices.
- On Windows, the window buttons sit at the top left.
- Board is now an experiment and starts off. Turn it on in Settings → Experiments. Everything in it is kept.

### Fixed

- Starting many agents at once, or an agent that dies, no longer leaves a thread running forever or half saved.
- Canvases damaged by moving layers in the layers list open again and say what was repaired. Layers dropped or grouped there now land where you put them.
- Canvas undo keeps working after an agent or another window saves.
- About Carbon no longer opens when an agent presses a shortcut in the browser.
- Pages load on Linux servers whose keyring is locked, and saved logins stay.
- Text you type after Carbon refuses to send a sign-in stays in the field.
- Dictating an answer to a question no longer puts it in the thread's draft.
- Threads without a project no longer show an id as if it were one.
- Atom conversations no longer appear twice in the Windows sidebar.
- Older pull requests and issues named in a reply get their icon and link.
- Settings no longer offers imports and options that need Carbon Cloud.

### Contributors

@matthieu-pm, @saiganesh2713

## 0.1.5 · 2026-12-22

### New

- **Carbon for Windows and Linux, caught up with the Mac.** Windows and Linux now ship from the same release as macOS, with the same free, local-only setup. Linux comes as signed `.deb`, `.rpm` and AppImage packages for x86_64 and ARM64. Windows comes as an x64 installer that Windows will warn about until it is code-signed. Both update in the app from now on. If you installed a 0.33 beta, download this release once from carbonhq.sh/download.
- **The Mac's window on Windows and Linux.** The window is frameless with the same toolbar as the Mac, and its minimize, maximize and close buttons sit on the right in each system's own style. On Windows 11, hovering maximize opens snap layouts.
- **Tray icon with thread counts.** Settings → General → Show in system tray keeps Carbon in the tray with the running or waiting count, as the Mac's menu bar does. Linux can now hide Carbon to the tray too.
- **Start at sign-in** works on Windows and Linux.
- **`carbon://` links open Carbon** on Windows and Linux, and opening Carbon a second time on Linux brings back the window you have.
- **Open in shows each app's own icon** on Linux.
- The `carbon` CLI installs on Windows again, from the same release as the Mac and Linux CLI.

### Improved

- On Windows and Linux, the GitHub CLI hint names the right install command, the microphone notice says where to grant access, Ctrl+Q asks before quitting, and notifications play a sound on Linux.

### Fixed

- The working spinner is the same size in the crew column, project rows and Home cards.
- The Design dashboard no longer warns about servers that are offline.

### Contributors

Matthieu

## 0.1.4 · 2026-12-19

### New

- **120 Hz rendering.** On a Mac with a ProMotion display, turn it on in Settings → Experiments and reopen Carbon for smoother scrolling and canvas movement. It uses more battery.

### Improved

- Long chats open and scroll more smoothly. Carbon loads older turns as you scroll back.
- On large canvases, panning, zooming, dragging and resizing take less work per frame.
- Carbon pauses decorative animations when you switch to another app and skips window blur on opaque themes.
- File links fit inside a sentence as compact chips.
- The usage chart shows Claude models in orange and ChatGPT models in cyan.
- Connecting to a local server skips a redundant certificate lookup. Secure connections reuse the system trust store for up to an hour.
- The Mac app and companion CLI still work without a Carbon account.

### Fixed

- Long quotes leave room for replies in threads and Atom conversations.
- The floating sidebar scrolls to the selected thread when you reopen it.
- Canvas selection outlines stay aligned when you pan, zoom, scroll or resize the window.
- Window transparency follows your theme through palette changes and reloads.
- Carbon reconnects promptly after a requested server restart.

### Contributors

Matthieu

## 0.1.3 · 2026-12-18

### Improved

- **New Thread** replaces New Task throughout Carbon, including menus and shortcuts.
- The Mac app and companion CLI remain free to use without a Carbon account.

### Fixed

- Carbon stops suggesting worktree setup once it detects a setup command for the project.
- The Board dot now appears only for unread messages in regular channels and clears while you’re viewing Board.
- Messages no longer show through the Needs you card.
- The free pull request panel hides paid review controls, including reviewer and label editing.
- Buttons keep their usual styling, and switches are white again in dark mode. The Capy theme has been removed.

### Contributors

Matthieu

## 0.1.2 · 2026-12-18

### New

- **Search the new workspace.** Find threads, Atoms, pull requests, files and settings in one search. You can also pin, rename or automate a thread from the results.
- **Manage an Atom’s threads.** Filter by project, read and reply without leaving the Atom. You can also stop work, archive a thread or open it on its own.
- **Switch agents or machines.** Switch agents in an idle thread and keep the recent conversation. Choose a linked checkout on another machine to bring your conversation and uncommitted changes with you.
- **Check usage by thread.** Open the cost estimate in the composer to see tokens and estimated API costs by model. Compare local threads over time in Settings → Usage.
- **Sync personal skills.** Edits and deletions to personal skills and scripts sync both ways with connected servers by default. Turn this off in Settings → Skills. Project skills stay in Git.
- **Save a conversation to Pages.** In Settings → Import, preview a Claude Code or Codex transcript and choose which messages to keep on your Mac.
- **Download files from chat.** Save linked files from the checkout to your Mac, including PDFs, images, CSVs and ZIP archives.
- **Choose what wakes a thread.** For pull requests your agent watches, choose whether it responds to human feedback, specific review bots, CI results or merge conflicts.
- **Customize Appearance.** Edit a theme preset, use your own wallpaper, adjust chat and code text sizes, or switch diffs to blue and orange.

### Improved

- **Follow work from the sidebar.** Hover over a thread to see its machine, model, subagents and pull requests. In Settings → Threads, choose when idle threads move to the bottom of their group.
- **Open Atom details from the top bar.** Create and manage Atoms from Home. Press ⌘⇧O to open Board.
- **Track work from the conversation.** See running agents, pending questions, permission requests and GitHub checks above the composer. Threads and Atoms now share the same composer controls.
- **Review pull requests in Carbon.** Check status and linked issues, filter activity by people or bots and post comments to GitHub. Switch between split and unified diffs, preview Markdown and mark files as reviewed.
- **Find and create automations.** Search by name or instructions, filter by trigger, project or status, or start with the weekly dependency update template.
- **Search Settings.** Jump to a setting by name. Each integration now has its own page. Edit your name and picture in Profile, manage connections and defaults in Models, and find paired machines in Devices.
- **Manage projects in Settings.** Projects & setup lists the same projects as the composer. Search by repository, edit a project or restore one you removed.
- **Set instructions and Git defaults.** Write personal instructions for every project or just one. Choose commit authorship, signing, branch prefixes and whether pull requests start as drafts.
- **Choose how to send a message.** Set Enter, ⌘Enter and ⌥Enter to steer the current turn, queue a message or start a new line.
- **Control alerts.** Choose which local and remote tasks can notify you, when to play a sound and whether banners show task titles.
- **Customize Carbon on your Mac.** Choose which sidebar pages appear, start Carbon at login and show running threads or requests for input in the menu bar. Carbon Island has been removed.
- **Keep browsing while agents work.** Agents reuse an idle tab or open a background tab without taking focus. In General, choose your search engine and where previews, external links and pull requests open.
- **Check a connected machine.** Open the machine menu in the composer to see live CPU, memory and disk usage.
- **Check for updates in Settings → Experiments.** The Beta updates switch moved there too.
- **The app and standalone CLI ship on Mac only for this release.** The installer has a new halftone background. Carbon runs without an account, with Cloud, shared workspaces and billing turned off.

### Fixed

- Agents leave tabs used for recordings and linked pop-ups alone when opening a page. Discarded tabs reopen at the requested address.
- Updating Carbon closes any Carbon Island helper still running from an earlier version so it releases its keyboard shortcuts.
- Submenus now open two pixels from their parent menu.

### Contributors

@matthieu-pm

## 0.1.1 · 2026-12-13

### New

- **Start a task in an existing worktree.** Choose your machine and checkout above the prompt. You can also start a fresh Cloud machine from a branch you’ve pushed to GitHub.
- **Turn a chat into an automation.** Right-click a chat and choose Automate this session. Review the draft, pick a schedule and save it.

### Improved

- **One project across machines.** The sidebar groups copies of the same Git remote and remembers which machine you used last.
- Carbon asks before reading Claude Code and Codex session records for token counts. You can change this in Settings → Accounts.
- Ask pins include the source file and line when Carbon can find them. The working indicator shows how long the turn has been running.
- Run `carbon update` on standalone servers to use existing worktrees and draft automations remotely.

### Fixed

- Task activity no longer opens the tools panel on its own.
- Multiple projects can share a source folder.

### Contributors

@matthieu-pm

## 0.1.0 · 2026-12-13 · notify

### New

- **Carbon for Mac and the CLI are stable.** Both ship as 0.1.0. The Mac app includes the CLI. On a standalone machine, run `carbon update`.
- **Beta updates are optional.** Everyone starts on stable. Turn on Beta updates in Settings → About to get early builds. Turn it off to wait for the next stable release without downgrading.

### Contributors

@matthieu-pm
