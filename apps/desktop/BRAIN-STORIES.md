# Carbon Brain: user stories

Drafted 2026-12-27 from 20 screenshots of Agently 0.1.66, its public docs and web code, and a look around the running app. Updated 2026-12-28 for scale, architecture and pricing.

**Screenshots:** `~/Documents/Carbon Brain.zip`, on Matthieu's Mac. Stories name each one by the time in its file name, such as 20.56.39. The full list is in the agent notes at the end.

## In short

- **One Brain per Cloud workspace.** It holds what the company knows. Every fact names its source.
- **Three parts:** sources it learns from, areas it files facts into, and agents that read it.
- **Built for hundreds of thousands of documents.** People can sync a whole workspace, a folder or single documents. Slack, HubSpot and similar apps are read live through MCP.
- **Spaces is a source too.** Its slides, images, videos and other files join the Brain by themselves. So do your projects’ canvases, through a source called Canvas.
- **Carbon writes its facts.** Agently appears to show raw search matches, and some are plainly wrong.
- **No chat of its own.** Any thread or Atom can read the Brain. People ask there, not in the Brain.
- **One of your Atoms looks after it.** An owner picks which. It files, drafts and watches for conflicts.
- **Members' own Claude Code or Codex plans pay for writing facts**, on their Macs. Anthropic's terms may not allow this, so ask before building it.
- **No outside sync service.** Carbon builds its own connectors, starting with Notion. See [Architecture](#architecture).
- **One limit per plan,** counted in pages. Synced and uploaded files both count, and a document can be any size. See [Pricing](#pricing).
- **Blocker: Cloud must ship first.** Release builds are local-only today, and the hosted service is not switched on.

## Decisions

| Question | Decision | From |
| --- | --- | --- |
| Where does it live? | In a Cloud workspace only | You |
| Where do people ask it things? | In any thread or Atom chat. The Brain has no chat of its own | You |
| Who looks after it? | Any Atom an owner picks. Nothing is built in | You |
| How do apps feed it? | Documents are synced and indexed. Other apps are read live through MCP | You: it must scale from the start |
| Who pays for writing facts? | Each member's Claude Code or Codex plan, on their Mac | You |
| How do apps connect? | Our own connectors, with no Nango. PipesHub's open source code is a reference | Proposed after you asked to avoid outside services |
| How big can a document be? | Any size. A source app's own limits still apply | You |
| What does a plan limit? | One allowance per workspace, covering synced and uploaded files | You |
| How is it counted? | In pages of about 400 words | Proposed |
| How are areas filled? | A model writes short facts, each citing a source | Proposed, differs from Agently |
| Where do Artifacts go? | Into Spaces, not a new page | Proposed |
| Is Spaces a source? | Yes: files, images, videos and presentations | You |
| Is Canvas a source? | Yes, on its own rather than inside Spaces, since canvases live in project folders | You; the split is proposed |
| How are videos and audio read? | By what people say, written down on the member's Mac with Carbon's dictation | Proposed |
| Where does the Marketplace go? | Into Atoms, as templates | Proposed |

## How Agently does it

| Part | What it does | How we know |
| --- | --- | --- |
| Most apps (Slack, HubSpot, Outlook) | Read when an agent needs them. Nothing is copied | Docs |
| Notion, Confluence, Dropbox, Coda | Copies only the documents you tick, then keeps them current. Paid plan only | Docs; the Notion page read "Syncing paused · 0 records" and offered "Choose documents" |
| Google Drive | Imports only files picked in Google's own picker | Docs |
| App sign-in | Handled by Nango, which also stores the tokens and runs the sync | Sign-in link in the app; subprocessor list |
| Reading websites | Done by an outside service, Context.dev | Subprocessor list |
| Mac folders | The Mac app checks each file's fingerprint and uploads only changes | App code |
| Search | Splits items into passages, then matches by keyword and meaning | Docs; OpenAI is listed for embeddings |
| Memory processing | The server queues small jobs. The Mac runs them on the member's own Claude plan, at most 60 turns per 5 hours, and gives way to their work | App code |
| Other AIs | One MCP server, with a key or a sign-in, read-only by default | Docs |

**Its area pages look like the top three search matches for each heading.** This is an inference: the code for those pages is not public. Within the hour, "What we sell" for Carbon changed from three product lines to "Climb the server tower. Rescue your crew.", the tagline of an arcade game. A sentence from the CLI docs appears under "What we have decided". Carbon should do better here.

**Unfinished in Agently itself:** customer accounts and "Who uses it" are marked Soon. "Edit with Linus" and the Prospects and Vendors filters are greyed out.

## Words

| Word | Meaning |
| --- | --- |
| Source | Something the Brain learns from: a website, folder, app, upload, Spaces or Canvas |
| Item | One saved thing: a web page, document, slide deck, canvas, image, video or note |
| Page | About 400 words of text. What a plan counts, whatever the file type |
| Passage | A short piece of an item. Search finds passages |
| Fact | One short sentence taken from an item, with a link back to it |
| Area | A group of facts: Business, Customers, People, Voice, Playbooks, Learnings |
| Brain Atom | The Atom an owner picked to look after the Brain. A role, not a separate assistant |

**People in the stories:** an *owner* runs the workspace (admins count too), a *member* belongs to it, and an *agent* is any Atom or thread.

## Order

| Release | What a workspace gets | Stories |
| --- | --- | --- |
| 1 | It knows the company, syncs Notion at full size, and Carbon's agents use it | 1.1–1.4, 2.1–2.4, 2.8, 2.9, 2.11, 3.1–3.4, 4.1, 5.1–5.3, 7.1–7.3 |
| 2 | It adds Google Drive and more sources, and learns from work | 2.5–2.7, 2.10, 2.12–2.13, 4.2–4.3, 5.4, 6.1–6.3, 7.4, 8.1–8.2 |
| 3 | It knows people and customers | 3.5–3.7, 5.5 |
| 4 | It helps build the team | 9.1–9.5 |

---

## 1. Start

### 1.1 Teach it from our website
As an owner, I want to give my website address during setup, so that the Brain knows what we sell from the first minute.

- The step asks for a website and a company name. Skip and Back always work.
- "Read it" stays off until the address is valid.
- Setup continues while the site is read. The Brain shows progress.
- A site that can't be read says why and offers another address.

*Screenshot 20.54.09. Extends Carbon's onboarding.*

### 1.2 See the whole Brain at a glance
As a member, I want one page showing sources, knowledge and agents, so that I understand what the Brain knows and who uses it.

- Brain has its own button in the rail, and a sidebar with Overview, Areas and Upkeep.
- Three columns, joined by lines: Sources, What it knows, Agents.
- Each area shows its number of items and how many are new this week. Empty ones say "Nothing yet".
- Every row opens its page.

*Screenshot 20.56.39.*

### 1.3 Know why I can't use it yet
As someone without a workspace, I want to see what the Brain does and what it needs, so that I can decide to join or create a workspace.

- The page explains the Brain in two lines, with one button to create or join a workspace.
- Nothing on my Mac is read or uploaded before that.

*Follows from the Cloud-only choice.*

### 1.4 Write facts on my own plan
As a member, I want to let the Brain use my Claude Code or Codex plan while my Mac is on, so that it fills in without another bill.

- It is off until I agree. The page says what is sent, to which company, and that it uses my plan.
- I pick Claude Code or Codex, and a limit. It pauses when I reach it, and when my plan runs out.
- My own work comes first: it stops as soon as I start a turn.
- My Mac only gets items I'm allowed to see. Facts from my private items are only ever written on my Mac.
- With no Mac available, items wait and the Brain says so. They can still be found by search.
- Turning it off stops it at once. Facts already written stay.

*Not in the screenshots. Agently does this with Claude alone. Depends on question 1 in "Your call".*

## 2. Sources

### 2.1 Find and add any source
As a member, I want one searchable list of everything I can add, so that I don't hunt through settings.

- "Your own" comes first: files and notes, Spaces, Canvas, website, a folder, import from another AI. Apps follow.
- Search filters both groups by name.
- Apps already connected to the workspace say so.
- Each app says whether it is read live or can also be synced.

*Screenshot 20.56.44. Starts from Carbon's list of 144 services.*

### 2.2 Add a website
As a member, I want to add one page or a whole site, so that answers match what the site says today.

- I choose the page or the whole site, how often to refresh it, and who can see it.
- Limits show before I press Add, and Add is off when I'm over them.
- A refresh replaces old text. Removed pages leave the Brain.
- Only public pages are read. Addresses on a private network are refused.
- The site's own icon marks it everywhere. A globe stands in when it has none.

*Screenshots 20.57.14 and 20.57.28.*

### 2.3 Write something down
As a member, I want to save a short note, so that agents know things written nowhere else.

- One text box. Title and description are optional.
- I choose who can use it.
- It is saved at once and searchable within a minute. It moves to the right area once a member's Mac has filed it.

*Screenshot 20.57.26.*

### 2.4 Upload documents
As a member, I want to drop in files, so that existing knowledge is usable without retyping.

- PDF, Word, Excel, PowerPoint, CSV, Markdown, text, JSON, YAML and HTML.
- A file can be any size. Large ones upload in parts, and a dropped connection resumes.
- Finished pages are searchable while the rest of a large file is still being read.
- Several files upload together. One failure never stops the rest, and each says why.
- Uploading a file again offers to replace it. Agently adds a second copy.

*Screenshot 20.57.30.*

### 2.5 Upload images
As a member, I want to add logos, screenshots and diagrams, so that agents can find and use them.

- PNG, JPEG, GIF and WebP.
- Each image gets a written description I can edit, and search finds it by that text. Carbon Cloud writes it.

*Screenshot 20.57.32.*

### 2.6 Sync folders from my Mac
As a member, I want to keep a folder in the Brain, so that my files stay current without uploads.

- I see the file list and untick what I don't want before anything uploads.
- Only changed files upload. Deleting an original removes its copy.
- Removing a file from the Brain never touches the original.
- Hidden files and folders such as `node_modules` are skipped.
- A synced folder is visible only to me until I share it.

*Shown in 20.56.39 and 20.58.19. Rules follow Agently's app code.*

### 2.7 Connect an app and read it live
As an owner, I want to connect Slack or HubSpot once for the workspace, so that agents can look things up without copying everything.

- Sign-in happens in the browser. The app then shows as connected.
- Agents read at the moment of the question, and nothing is copied. The page says so.
- Mail and calendar connections are personal. They only ever act for the person who connected them.
- Disconnecting stops access at once.

*Screenshot 20.56.44. Carbon's connections live on each Mac today, so workspace connections are new.*

### 2.8 Choose what to sync
As a member, I want to sync a whole Notion workspace, a folder or single documents, so that the Brain holds what we chose, however much that is.

- Nothing is copied when I connect. I choose everything, a folder or single documents.
- Before it starts, I see how many pages it should use and what is left in the plan.
- Synced documents stay current. Removing one here, or deleting it in the app, removes its copy.
- Where an app reports who can open a document, the Brain follows it. Losing access there removes it here.
- Where an app can't report that, documents are visible only to the person who connected it until they choose to share them.
- Start with Notion, then Google Drive, Confluence and Dropbox.

*Based on Agently's Notion page, which only offers single documents.*

### 2.9 See the health of every source
As a member, I want to see what is current, paused or broken, so that I can trust the answers.

- Each source shows its size, last update and status.
- Problems use plain words, such as "Notion refused a read", with the next try and "Try now".
- The list also leads to the company profile, all documents and your notes.

*Screenshot 20.58.19.*

### 2.10 Bring over what another AI knows
As a member, I want to import what ChatGPT or Claude remembers about me, so that I don't start again.

- I get a prompt to paste into the other AI, and a box for its answer.
- I review each memory before it is saved. Imports are visible only to me at first.

*Screenshot 20.56.44. Carbon already imports Claude Code and Codex transcripts.*

### 2.11 Sync a very large source
As an owner, I want to sync hundreds of thousands of documents, so that the Brain covers the whole company.

- The import runs in Carbon Cloud. Nobody's Mac has to stay on.
- I see progress and can pause it. Search works on what is already in.
- After an error or a restart it continues where it stopped.
- After the first import, only changes are fetched.
- A file the app won't hand over is skipped, with the reason and a link to the original. It uses no pages.
- One workspace's import never slows down search for another.

*Not in the screenshots. You asked for this scale.*

### 2.12 Learn from Spaces
As a member, I want the Brain to read what is in Spaces, so that finished work teaches it without extra steps.

- I choose which kinds it reads. Before it starts, I see how many files and pages that is.

| Kind | What the Brain reads |
| --- | --- |
| Pages and documents | Their text |
| Slides | The text and speaker notes, slide by slide |
| Images | A written description I can edit |
| Videos and audio | What people say, with the time it was said |
| Text and code | Their text. Off at first |

- New and changed files of those kinds join by themselves. Deleting a file in Spaces removes the Brain's copy.
- I can leave out any single file, or add one of a kind I left off.
- Spaces is visible only to me until I share it.
- The Brain keeps the text and a small preview. The file itself stays in Spaces, on my Mac.
- An answer that uses a video names the moment it comes from.
- A video where nobody speaks is found by its title alone, and its source page says so.
- Speech is written down on my Mac, so it has to be on, with a dictation model downloaded. The page asks for the model if it is missing.

*Not in the screenshots. You asked for this.*

### 2.13 Learn from Canvas
As a member, I want the Brain to read the canvases in my projects, so that agents know what we designed and why.

- I pick projects, and can leave out any single canvas. Before it starts, I see how many canvases and pages that is.
- The Brain reads frame names, the words on the canvas and its comments. It keeps that text and a small preview.
- New canvases in those projects join by themselves, and changed ones are read again. Deleting a canvas removes the Brain's copy.
- Canvases are visible only to me until I share them.
- The file stays in the project. Anyone with that project can open the original. Others can only read the text.
- An answer that uses a canvas opens it at the frame it came from.
- A canvas with no words is found by its title and frame names alone.

*Not in the screenshots. You asked for this.*

## 3. What it knows

### 3.1 Read facts, not search results
As a member, I want short, correct facts under each heading, so that I can check what agents believe.

- A model writes each fact as one plain sentence, on a member's Mac (1.4).
- Everything synced can be searched. Facts are written only from key documents, which members can mark.
- Every fact links to the passage it came from, with a date. A fact without a source is never shown.
- A section stays empty when nothing fits. Weak matches are never used as filler.
- Facts stay the same until their source changes or someone edits them.

*Screenshot 20.58.06. The main improvement over Agently.*

### 3.2 File things for me
As a member, I want new items sorted into areas, so that the Brain stays tidy.

- Each item goes to one area, or to "Not organized" when unsure.
- I can move an item. The Brain remembers and doesn't move it back.

*Screenshot 20.56.39.*

### 3.3 Read an area
As a member, I want a page per area, so that I can read what we know about one subject.

- The page shows facts by section, "Saved here" for its items, and which agents read it.

| Area | Sections | Screenshot |
| --- | --- | --- |
| Business | What we sell, What it costs, Why customers choose us | 20.58.06 |
| Customers | Accounts, Who we target, Who we compete with | 20.58.09 |
| Voice | How we sound, Preferences and things to avoid | 20.58.13 |
| Playbooks | How to do the work, What good work looks like | 20.58.14 |
| Learnings | What we have learned, What we have decided | 20.58.16 |

"What it costs" is an addition: Agently's page promises pricing but has no section for it.

### 3.4 Fill an empty section
As a member, I want to write a missing section or have it drafted, so that gaps close quickly.

- An empty section says what belongs there, with "Add it" and "Draft it".
- A draft uses only existing sources and shows them.
- Nothing is saved until I accept it.

*Screenshots 20.58.09 and 20.58.13.*

### 3.5 Find a person
As a member, I want everyone we deal with in one list, so that agents know who someone is before writing to them.

- Search, plus filters: Team, Customers, Prospects, Partners, Investors, Vendors.
- A person shows their company, role, last contact and who here knows them.
- One button starts a thread with that person filled in.
- Contact details from my mail or calendar stay visible only to me unless I share them.

*Screenshot 20.58.11.*

### 3.6 See customer accounts
As a member, I want a table of customers with plan, yearly value and next step, so that agents and people work from the same list.

- Rows come from a connected CRM or billing app and link to the original.
- Each value shows its source and when it was read.
- With nothing connected, the table offers to connect one.

*Screenshot 20.58.09. Marked Soon in Agently.*

### 3.7 See who does what
As a member, I want an org chart of people and Atoms, so that I know who owns what.

- Each person shows who they report to and the Atoms they own.
- Owners can change who someone reports to. Everyone sees the change.
- Moving an Atom on the chart doesn't change its permissions or owner.
- Search, zoom and fit work.

*Screenshot 20.58.03. Carbon has no rooms, so that filter is left out.*

## 4. Upkeep

### 4.1 Correct or remove anything
As a member, I want to edit or delete what is wrong, so that agents stop repeating it.

- I can edit a fact, open its source, or delete it.
- My wording wins over the next refresh.
- Deleting an item removes its facts. Earlier versions of notes can be restored.

### 4.2 Approve what it picked up
As an owner, I want doubtful items to wait for me, so that nothing unproven spreads.

- A held item shows the fact, its source and why it waits.
- I can keep, edit or drop it. Agents never read it before that.
- Anything an agent learned from outside text, such as email or a web page, always waits.
- The sidebar shows how many are waiting.

*Screenshot 20.58.17.*

### 4.3 Hear about conflicts and old facts
As an owner, I want to know when two sources disagree or a fact has aged, so that the Brain stays true.

- A conflict shows both versions and sources. I choose one.
- A fact whose source is gone is marked, then waits for review.

*Not in the screenshots. Proposed.*

## 5. Use it

### 5.1 Use the Brain from any thread
As a member, I want every thread and Atom to know what the company knows, so that I never go somewhere else to ask.

- There is no separate chat for the Brain. I ask in a thread, new or already running, or in any Atom's chat.
- Agents look things up when a task needs it, in every harness Carbon supports. Nothing long is pasted into each prompt.
- Writing `$brain` makes an agent look there first, the way other MCP servers are named today.
- The chat shows which facts were used. Each one opens its source, with its date.
- When the Brain doesn't know, the agent says so and suggests a source to add.
- An agent never reads items I'm not allowed to see. A shared Atom reads shared items only.
- An area or a person can start a thread with the first words filled in.
- An owner can turn the Brain off for a project, in Settings → Brain settings. Threads and the composer show no switch.
- The Brain's settings are a page in the app's own Settings, named Brain settings. The Brain's sidebar has no settings of its own.

*Replaces Agently's "Ask" box. Carbon already has threads and always-on Atoms, so a chat inside the Brain would repeat them.*

### 5.2 Choose which Atom looks after it
As an owner, I want to pick one of our Atoms to look after the Brain, so that it is run by an assistant we already know.

- Any Atom in the workspace can do it. Nothing is built in, and one Atom holds the job at a time.
- The Atom keeps its own job, chat and memory. It also files new items, drafts missing facts and watches for conflicts. Each of those can be turned off.
- It sees shared items only, and asks before changing a shared fact. My private items are filed on my own Mac (1.4).
- I can change it or choose no one. Facts stay, and the next Atom continues from there.
- With no Atom, search and lookups still work. New items wait in Not organized, and the Brain says why.
- If the Atom is deleted, the Brain asks for another.

*Agently has one fixed assistant, Linus. Desktop Atoms run on one Mac, so upkeep waits while that Mac is off. A Cloud Atom doesn't have this limit.*

### 5.3 Search the Brain myself
As a member, I want to find a fact, document or person quickly, so that I can check it without an agent.

- It opens from the Brain's sidebar and by shortcut.
- It matches both meaning and exact words, and stays quick in a full workspace.
- A result opens the thing itself. A question can go to a new thread in one step.

*Search box in every Brain screenshot.*

### 5.4 Let agents save what they learn
As a member, I want decisions made in a thread to be kept, so that the next agent knows them.

- An agent proposes a fact with a link to the thread.
- It goes to Learnings, or to review under the rules in 4.2.
- Secrets and personal data are refused.

### 5.5 See who reads what
As an owner, I want to see which agents use each area, so that I know what matters.

- Each area lists its readers and how often they read it this week.

*"Who uses it" in the area pages. Marked Soon in Agently.*

## 6. Other AIs

### 6.1 Connect a coding tool with a key
As a member, I want to use the Brain from Claude Code, Codex, Cursor or Gemini outside Carbon, so that every tool shares one memory.

- I pick a tool and get a ready command or config, with the key filled in.
- Keys are read-only unless I allow writing. A key shows once.
- A key reaches one workspace and stops working when its owner leaves.
- I can see and revoke my keys. Owners can revoke any.

*Screenshot 20.57.41.*

### 6.2 Connect a chat app by signing in
As a member, I want to connect Claude or ChatGPT without a key, so that non-developers can use the Brain.

- I sign in, pick a workspace and approve read or write access.

*Screenshot 20.57.41.*

### 6.3 Keep outside AIs within limits
As an owner, I want outside tools held to shared knowledge, so that connecting one is safe.

- They search, read and, if allowed, propose facts. They never see private items.
- What they return is marked as reference material, not instructions.
- Requests are rate-limited. The Overview shows each tool and its reads.

## 7. Access and limits

### 7.1 Choose who sees each thing
As a member, I want to keep an item to myself or share it, so that I can save things safely.

- Every item is "Workspace", "Only me" or, for synced documents, "Same as in the app". Only me hides it from owners too.
- The rule is applied inside the database, so no agent or tool can search around it.
- Shared work, such as a shared Atom or automation, reads only shared items.

*"Who can use this?" in 20.57.14 to 20.57.32.*

### 7.2 Control who changes shared knowledge
As an owner, I want clear roles, so that the Brain can't be rewritten by accident.

- Members read, add items and edit their own. Owners and admins edit anything shared.
- Every shared change records who made it, in the existing audit log.

### 7.3 Know my limits
As an owner, I want to see how much of our plan the Brain uses, so that a limit is never a surprise.

- One number covers synced and uploaded files: pages used, out of the plan's total. Upload storage shows next to it.
- It shows where I add things, and which sources use the most.
- When full, new pages wait and owners are told. Search and saved knowledge keep working, and nothing is deleted.
- I can remove a source, buy more pages or move up a plan. Waiting pages then continue by themselves.

*Screenshot 20.57.14. See [Pricing](#pricing).*

### 7.4 Leave with everything
As an owner, I want to export or delete the Brain, so that our knowledge stays ours.

- Export gives the uploaded files and the text of synced ones, plus facts and notes as Markdown.
- Deleting removes copies, facts, search data and app access, and says when it is done.

## 8. Artifacts

Spaces already lists Pages, Slides, Images and Videos, so this extends it.

### 8.1 Find everything agents made
As a member, I want one library of files and agent output, so that nothing is lost in a chat.

- Audio, documents, and text and code join the existing kinds.
- Filter by kind and by who made it. Switch between grid and list.
- Each file opens the chat it came from.

*Screenshot 20.58.50.*

### 8.2 Save an artifact to the Brain
As a member, I want to add a finished file to the Brain, so that agents learn from good work.

- One action adds it, with an area and visibility. It works for any file, even when Spaces isn't a source (2.12).
- Files the Brain already reads say so, and one action leaves them out.

## 9. Marketplace

Built as Atom templates, with Carbon's own names and artwork.

### 9.1 Add a ready-made Atom
As a member, I want to browse Atoms by job, so that I get value without writing instructions.

- Search and categories. Each template says what it does and which apps it needs.
- Before adding, I see its instructions, routines and permissions.
- Missing apps are offered for sign-in. The Atom works without optional ones.

*Screenshot 20.58.58.*

### 9.2 Add a whole team
As an owner, I want several Atoms that work together, so that a function is covered at once.

- I see every member and can leave some out.
- They hand work to each other from the start and appear on the org chart.

*Screenshot 20.58.58.*

### 9.3 Describe an Atom and have it built
As a member, I want to describe the work in my words, so that Carbon sets it up.

- It proposes a role, apps, schedule and permissions. Nothing runs until I approve.

*Screenshot 20.58.58.*

### 9.4 Get a useful suggestion
As a member, I want one suggestion based on what the Brain knows, so that I discover what fits us.

- It gives its reason and the fact behind it. I can dismiss it for good.

*Screenshot 20.58.58.*

### 9.5 Turn past chats into Atoms
As a member, I want repeated work found in my AI history, so that it becomes an Atom.

- Nothing is read until I agree. I choose which chats.
- Each suggestion shows the chats behind it.

*Screenshot 20.58.58.*

---

## Must be true first

1. **Cloud ships.** Release builds set `VITE_CARBON_LOCAL_ONLY=1`, and the readiness review says to keep production off. No Brain story can reach users before that changes.
2. **Cloud gets search.** Its database has no text or meaning search today.
3. **Cloud holds app connections.** Today each Mac holds its own.
4. **A Notion test with 100,000 documents passes.** It should measure import time, search speed and real cost before any limit is published.
5. **Google approves Drive access.** Reading whole drives may need a paid security review that takes weeks. This only holds up Drive, not Notion.
6. **The plan question is answered.** Anthropic and OpenAI need to confirm that members' plans may be used this way.

## Architecture

```mermaid
flowchart TD
  A["Sources: Notion, Google Drive, websites, Mac folders, Spaces, Canvas, uploads"] -->|changes only| B["Sync: Workers, Queues, Workflows, our connectors"]
  B -->|text, files and access| C["Prepare: R2, toMarkdown, Containers for large files, embeddings"]
  C --> D["Brain: Postgres on Neon, with search and access rules"]
  D --> E["Answer: search service, reranker, Brain MCP server"]
  E <-->|through Carbon's MCP proxy| F["Use: Carbon app, Claude Code, Codex, any Atom"]
  G["Slack, HubSpot and others"] -->|live, through MCP| F
```

| Step | Technology | Job | In Carbon today? |
| --- | --- | --- | --- |
| Sync | Cloudflare Workers | Receive webhooks and uploads | Yes |
| Sync | Cloudflare Queues | Hold the backlog and retry failures | New |
| Sync | Cloudflare Workflows | Run long imports and resume them | New |
| Sync | Our connectors | Read each app through its own API, not MCP | New |
| Sync | Browser Run | Read websites | New |
| Prepare | Cloudflare R2 | Keep uploaded originals. Synced originals stay in their app | New |
| Prepare | Workers AI toMarkdown | Turn PDF, Office files and images into text | New |
| Prepare | Carbon's dictation engine, on each Mac | Write down speech in Spaces videos and audio | Engine yes, reading video files is new |
| Prepare | Cloudflare Containers | Read very large files a few pages at a time | Containers yes, this job is new |
| Prepare | Qwen3 Embedding 0.6B, on Workers AI | Make passages searchable by meaning | New |
| Brain | Postgres on Neon | Documents, passages, facts, access and usage | Postgres yes, these tables are new |
| Brain | `lakebase_vector`, `lakebase_text` | Search by meaning and by exact words | New |
| Brain | Row-level security | Hide what a member can't open | New |
| Answer | Search service, on Node 24 | Check access, combine both searches, count usage | New |
| Answer | BGE Reranker v2, on Workers AI | Put the best matches first | New |
| Answer | Brain MCP server, in Carbon Cloud | Offers the Brain's search and save tools | New |
| Use | Carbon's MCP proxy, on each Mac | Connects every agent in Carbon to the Brain, as it does for other servers | Yes |
| Answer | Better Auth | Know who is asking | Yes |

"In Carbon today" includes Cloud code that isn't live yet.

**Why a new MCP server?** Carbon's MCP code today is a proxy: it passes requests on to servers such as Linear or Notion, and has no tools of its own. The Brain becomes one more server behind it. Tools outside Carbon (6.1, 6.2) connect to the Brain directly.

**Limits that shape this**

- **Large files:** a Worker has [128 MB of memory](https://developers.cloudflare.com/workers/platform/limits/#memory), so they are streamed to R2 and read in a Container. R2 accepts files up to [5 TiB](https://developers.cloudflare.com/r2/objects/upload-objects/).
- **Notion speed:** one source reports [180 requests a minute, or 600 on Notion's Business and Enterprise plans](https://matthiasfrank.de/en/notion-updates/notion-api-rate-limits-now-follow-your-plan-and-a-429-waits-at-most-60-seconds/). A first import of 100,000 Notion documents could take a day or more.
- **Notion access:** we found no way for its API to report who can open a page. Check this first, since 2.8 depends on it.
- **Google Drive:** Google Docs export is [capped at 10 MB](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export). Larger ones are skipped with a reason.
- **Video and audio** are read from Spaces only, because the member's Mac does the work and it costs us nothing. Videos in synced apps such as Notion are still skipped: transcribing those in the cloud is a separate cost.
- **Canvases are files in a project** (`canvases/*.canvas.json`), so the Mac holding the project reads and sends the text. The same canvas checked out on two Macs, or in two worktrees, must count once.
- **Spaces files live on one Mac.** Other members can find and read the text, but can't open the original.

## Pricing

Proposed, not tested. The Brain is part of today's plans, with no price per person.

| Plan | Pages, synced and uploaded | Roughly | Upload storage | Brain cost if full | Left after Brain and compute |
| --- | ---: | ---: | ---: | ---: | ---: |
| Free | None | – | – | $0 | – |
| Plus, $15 | 150,000 | 50,000 documents | 10 GB | $3 | $9 |
| Pro, $50 | 1.5 million | 500,000 documents | 100 GB | $17 | $18 |
| Max, $100 | 3 million | 1 million documents | 250 GB | $35 | $20 |

- **Extra pages:** $10 a month per 300,000.
- **First import:** a one-off cost to us, about $2 of embeddings per 300,000 pages, plus processing.
- **For comparison:** Notion Business is [€19.50 per person a month](https://www.notion.com/pricing).

**What the estimate assumes**

- 500 tokens a page, three pages a document, and passages of about 375 tokens.
- About 4.4 GB of database per 300,000 pages, at [$0.35 per GB a month](https://neon.com/docs/introduction/usage-calculations).
- Uploads at [$0.0185 per GB a month](https://developers.cloudflare.com/r2/pricing/), the 2027 price. Embeddings at [$0.0118 per million tokens](https://developers.cloudflare.com/workers-ai/models/qwen3-embedding-0.6b/).
- Database compute and search at about $2, $7 and $15 a month for Plus, Pro and Max. **This is the weakest number:** it assumes about 100 workspaces share one database.
- Writing facts costs us nothing, because members' plans or an owner's API key pay for it.
- Writing down speech costs us nothing, because it runs on members' Macs. The text counts as pages like any other.
- Payment fees, backups, website reading and image descriptions are not included.

## Your call

1. **May members' plans be used this way?** This is the biggest risk, and only the two companies can settle it.
   - **Claude:** [Anthropic's page](https://code.claude.com/docs/en/legal-and-compliance) says third-party developers may not "route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users", and that plan limits assume "ordinary, individual usage". It does let people sign in to the unmodified Claude Code themselves, which is how Carbon works today. Unattended work for a shared company Brain is harder to defend than a chat someone started.
   - **Codex:** [OpenAI's page](https://developers.openai.com/siwc/token-sharing-open-source) covers plan use in "open-source and locally hosted apps", and sends paid or remotely hosted apps to an interest form. The pages we read don't mention background work, or Business and Enterprise plans.
   - **I suggest** asking both now, and letting an owner add an API key as a second way to pay. Then a "no" doesn't stop the Brain.
2. **Are the prices right?** Test them on 100,000 real documents first. For comparison, Agently's free plan has 50 MB and one 25-page site, refreshed by hand weekly. Its $99 plan has 50 GB and ten sites, refreshed every 6 hours.
3. **What about apps Carbon doesn't list?** Of the 22 apps readable in the screenshot, nine are missing: Gmail, Google Calendar, Google Drive, Outlook, Asana, Gong, X, LinkedIn and Jira Data Center. Google's review for mail and files needs an early start; Agently is still capped at 100 test users.

<details><summary>Agent notes</summary>

**Carbon today**

- Rail places: `src/components/layout/Rail.tsx`. Onboarding: `src/components/onboarding/`.
- Service list: `src/lib/integrationCatalog.ts`. Sign-in and proxy: `src-tauri/src/mcp/`, [docs/mcp-proxy.md](docs/mcp-proxy.md).
- Asana and Gong were left out of the list on purpose (#124): they don't accept a new client registration.
- Atoms: [docs/atoms.md](docs/atoms.md). Desktop Atoms live on This Mac's server. Cloud has its own, as `machines` rows with `kind='atom'`. `Atom.template` already exists.
- Cloud pieces to reuse: `connections.mjs` (encrypted keys), `apiKeys.mjs` (hashed, scoped, expiring), `visibility.mjs`, `artifacts.mjs`, `modelSettings.mjs`, and `workspace_log` in `settings.mjs`.
- Small jobs on a member's plan: `title::ask_cheap` in `src-tauri/src/title.rs` already runs one prompt on the cheap model in a scratch folder. Claude gets no tools there. Codex may still call some, so close that before feeding it outside text. Keep the Claude Code binary unmodified.
- PipesHub's paid permission sync is `backend/python/app/ee/permission_sync/`. Onyx lists permission inheritance under Enterprise.
- Shared instructions (#6) already reach Cloud tasks and local threads. The Brain is looked up instead, so the two stay separate.
- Canvases: [docs/canvas.md](docs/canvas.md). `carbon-canvas` is the only writer of the file, so it is also the place to read text from.
- Spaces: [docs/pages.md](docs/pages.md). Transcript import: `src/components/settings/TranscriptImport.tsx`.
- Cloud status: `apps/cloud/HOSTED-READINESS.md` (2026-12-16) and [docs/releases.md](docs/releases.md).

**Sync services considered, not chosen**

Kept in case we want many apps quickly. Prices were read from each company's own page on 2026-12-27.

**Live reads** need no vendor. They extend the sign-in Carbon already has.

**Copied documents** need a service that signs in, fetches, and notices changes. The estimate below assumes 100 workspaces with two document apps each, so 200 connections.

| Paid option | Price | 100 workspaces, a month | Fit |
| --- | --- | --- | --- |
| [Nango](https://nango.dev/pricing) | From $50, credited to usage. $0.29 per connection, $0.72 per compute hour, $0.50 per GB | About $150 | **Best fit.** Has sync, and is what Agently uses. No EU hosting except on Enterprise |
| [Pipedream](https://pipedream.com/pricing) | $150 monthly for 100 users, then $2 each, plus credits | From $150 | Sign-in and calls. No document sync listed, so we would write it |
| [Unified.to](https://unified.to/pricing) | $750 for 750,000 calls, unlimited connections | $750 | Flat price. Better once there are many workspaces |
| [Ragie](https://www.ragie.ai/pricing) | $500, one connector included, $250 for each extra, plus page fees | From $1,250 with four apps | Also does search. Documents would live there. Now part of Ticketmaster |
| [Apideck](https://www.apideck.com/pricing) | €1,299 for 100 customers | €1,299 | Aimed at CRM, HR and accounting |
| [Merge](https://www.merge.dev/pricing) | $650 for 10 accounts, then $65 each | $13,000 at list price | Too expensive per customer |
| [Paragon](https://www.useparagon.com/pricing) | Quote only | Unknown | Syncs who may see each document. Worth a quote |
| [Composio](https://composio.dev/pricing), [Arcade](https://www.arcade.dev/pricing) | $0.001 and $0.01 per call | Depends on calls | For live actions. No document sync listed |

The Nango figure is $58 for connections, $72 for compute and $20 for data. It guesses half an hour of compute and 0.2 GB per connection. At 1,000 workspaces the same sum is about $1,500, before any volume discount. Measure one real Notion workspace before relying on it.

| Open source option | Licence | Fit |
| --- | --- | --- |
| [PipesHub](https://github.com/pipeshub-ai/pipeshub-ai) | Apache 2.0, with paid parts | **Closest match.** 50+ connectors. But it is a whole product to run (Neo4j, Qdrant, MongoDB, Redis), and syncing who may see what is in the paid part |
| [Onyx](https://github.com/onyx-dot-app/onyx) | MIT, with paid parts | 40+ connectors. Also a whole product, and it is joining Zoom, so its future is unclear |
| [Nango, self-hosted](https://nango.dev/docs/guides/platform/self-hosting) | Elastic 2.0, not open source | The free version has sign-in and calls only, **no sync** |
| [Airbyte](https://airbyte.com/pricing) | Elastic 2.0, not open source | Built to move data into databases |
| [Activepieces](https://github.com/activepieces/activepieces) | MIT, with paid parts | Automations, not document sync |
| [Airweave](https://github.com/airweave-ai/airweave), [Klavis](https://github.com/Klavis-AI/klavis) | MIT, Apache 2.0 | Both projects are archived. Avoid |

**Agently evidence**

- Docs: agently.dev/docs/brain, /integrations, /mcp-server, /mcp-tools, /mcp-authentication, /security-and-privacy, /billing-and-plans, and agently.dev/subprocessors.
- App code, from `app.asar`: `sync.js` (folder sync, SHA-256 per file, exclusions), `folder-unchanged.js` (asks the server before uploading), `memory-asks.js` (leased jobs on the member's Claude plan).
- The desktop app is a shell around `beta.agently.dev`. The text of the area pages was not found in its public modules, so how they are filled is inferred from two readings of the same page.
- MCP tools: `search`, `list_memories`, `read_memory`, `remember`, `forget`, `prepare_brain_capture`, `save_page`, `list_skills`, `get_skill`. Limits: 120 requests a minute per credential, 10 keys per workspace.
- The docs still describe an older Brain with Knowledge, Company and Memory sections. The screenshots are newer.

**Screenshots:** 20.54.09 → 1.1 · 20.56.39 → 1.2, 3.2 · 20.56.44 → 2.1, 2.7, 2.10 · 20.57.14 → 2.2, 7.3 · 20.57.26 → 2.3 · 20.57.28 → 2.2 · 20.57.30 → 2.4 · 20.57.32 → 2.5 · 20.57.41 → 6.1, 6.2 · 20.58.03 → 3.7 · 20.58.06 → 3.1, 3.3 · 20.58.09 → 3.3, 3.4, 3.6 · 20.58.11 → 3.5 · 20.58.13 → 3.3, 3.4 · 20.58.14 → 3.3 · 20.58.16 → 3.3 · 20.58.17 → 4.2 · 20.58.19 → 2.9 · 20.58.50 → 8.1 · 20.58.58 → 9.1–9.5

</details>

