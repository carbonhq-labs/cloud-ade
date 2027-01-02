# Live editing

Items at the Workspace level of Spaces are edited together (#450). Pages, slides and canvases do. Personal items have one owner and none of this.

## The room

**An open item has a room in the service's own process** ([liveRooms.mjs](../../cloud/liveRooms.mjs)). The API runs as one process, so a room needs no address and no storage of its own. A second API process would need rooms that live outside it.

**On Cloudflare the container has to be told that people are in it.** An open WebSocket only passes through the Durable Object, which does not count as use, so the container would stop after three minutes with people typing. The object wakes each minute and asks the container how many connections are open (`x-carbon-live`), and renews its time while there are any ([container.mjs](../../cloud/cloudflare/container.mjs)). Accepting the socket there would also keep it up, but would hold whatever a slow reader leaves unread in the memory everyone shares.

- **The saved Markdown stays the document.** The room turns it into a Yjs document when the first person enters, passes edits on as they come, and writes Markdown back once typing pauses (1.5s, 8s at the latest). Nothing of Yjs is stored, so a room that ends, or a service that restarts, loses only what every open editor still holds.
- **Each opening of a room has an `epoch`.** Two Yjs documents made from one text share no history, and joining them doubles the text. So an editor whose epoch is not the room's never sends its Yjs state. It sends its Markdown to `catchUp`.
- **Anything else that writes an item goes to the database as before**: an agent, a restored version, a move. The room sees a revision it did not write, joins that text with its own from the last text both had, and passes the difference on.
- **Saves of one sitting share a version**, a new one every five minutes, or a hundred versions would hold a few minutes of typing.

**The service reads and writes a page with the editor's own extensions** ([pageFormat.mjs](../../cloud/pageFormat.mjs)), which both import. Yjs drops a node its schema lacks, for everyone in the room. So **a change to those extensions raises `pageVersion`**, and the service turns away an app on another version instead of letting it in.

**A page has one of two forms.** `rich` shares the editor's tree. `source` shares the Markdown text, for a page the rich editor cannot keep whole and for one too large to convert at each save. A page that stops fitting its form is opened anew in the other. A list item that opens with code, a quote, a table or another list is `source` too: the editor's Markdown loses it on the way back.

**An edit is confirmed by its number, and only once it is saved.** `saved` carries the last one the database holds. The service must never confirm an edit it did not keep: one that failed, or that builds on one it never got, costs the seat its place (`left`), and the editor enters again and sends what the room lacks. A `reset` starts a room's document over and says in `count` how many of that editor's edits the new one has.

**One person must not fill the service's memory.** A message, the queue behind a slow one, what a stopped reader has not read, and the document itself each have a limit at the top of the file. Past the document's, it starts over from its text.

## The connection

**This Mac's server holds one socket for everything open** ([live.rs](../src-tauri/src/pages_workspace/live.rs)), since it holds the login and knows the way round a refused IPv6 address. It passes messages through without reading most of them. Each open editor is a `seat`, as two windows may show one page. A seat that says nothing for a minute is gone. The socket opens when an editor asks and closes 90 seconds after the last one leaves, so the service can rest.

**Both ends say they are there in messages of their own** (`{t:"alive"}`), every 20 seconds. Cloudflare answers WebSocket pings itself, so a ping proves nothing about the other end. Neither side gives up while bytes still move: the sender counts what really goes out, and says ahead of a long message how long it is (`sending`). A canvas of 8 MB takes minutes on a slow line, and would otherwise be cut off and started over for ever.

**Who may be in a room is asked again**: on entry, every 20 seconds while the item is being edited, every 15 minutes otherwise, and at once when somebody is removed or signs out. The service names people itself. A name a client sends is never used.

## The editor's side

**One `LivePage` per open page holds the shared document** ([livePage.ts](../src/lib/livePage.ts)), and the rich editor, the source field, the title and the offline draft all go through it. `usePageDocument` makes it, by a dynamic import, since Yjs and the extensions belong in no first paint.

- **It may hold another document after a reconnect, and the editor must follow.** `generation` rises and [liveEditor.ts](../src/components/spaces/liveEditor.ts) swaps its plugins in one step, asking the editor itself which document it is bound to. Left on the old one it looks fine and sends nothing. The old plugins leave before the new ones come, since ProseMirror hands a plugin the state of the one it replaces. Never keep that in the extension's storage: React can make two editors from one extension, and they share it.
- **It keeps a second document of what the room has confirmed**, beside the edits it has not. The draft's base is read from that one. Read from the page on screen instead, a base holds words that are still only here, and the next join takes them for ones somebody deleted.
- **Undo belongs to the document, not the editor.** Every start of the editor's plugins destroys theirs, which leaves Undo silently empty, so its history is kept beside the document.
- **Typing in the source of a `rich` page is read as Markdown once it pauses.** Others' words join it word by word (`mergeTyped`), never by paragraph, which would drop a teammate's word typed in the same second.
- **Text nobody touched keeps the spelling it was saved in.** Read back from the document it is respelled, which is not an edit, and must never open a page in its other form.
- **Every key has to be in the text before its number is used.** The page is read a moment after typing, so whatever sends or closes calls `flush` first. An input method still choosing a letter holds others' words back until it is done.

## Who is here

Everyone on the page is drawn in its bar, the reader first. The room tells each window who it is (`you`). Clicking somebody follows their view, which travels as the block at the top of their window and how far into it, since two windows wrap text differently. Scrolling or typing stops it. Following somebody who follows leads to whoever that one follows, and a circle stands still (`leadOf`), or two windows would swap places for ever. An agent has no view, so it is followed by where it last wrote. `carbon pages --workspace` names the agent behind an edit, and it stays in the room for a while after one.

## Offline, the latest wins

After a break of more than ten seconds, or in a room with another epoch, the two sides are joined by paragraph. Where both changed the same one, **the version written last is shown and nobody is asked**. The other goes into the page's history first. When a paragraph was written is kept beside the draft, and by the service from its versions, with the two clocks compared.

A room that cannot be reached is gone round: after 12 seconds the same text goes to `catchUp` over HTTP. It carries the seat and how many of its edits the base holds. Where the room took more than that, the service only answers how many (`held`), and the app asks again from there. Without it, the start of a sentence that did arrive is added beside the whole of it.

## Slides

**A deck is a third form of the page rooms**, `deck` ([deckForm.mjs](../../cloud/deckForm.mjs)), so drafts, catching up, history and agents are the page's own. [itemText.mjs](../../cloud/itemText.mjs) says how each kind of item is joined. The saved JSON stays the document.

- **A list whose items have ids is a map, never a Yjs array**, with each item's place beside it (`\0list`, `\0at`). A slide moved in an array is a deletion and a copy, and loses what somebody types in it meanwhile. Keys that start with `\0` are the document's own.
- **What people write is joined by letter, and everything else is a choice** (`WORDS` in [deckText.mjs](../../cloud/deckText.mjs)). A new text field of the format belongs in that list, or the last person to type in it replaces the others' words.
- **Two slides, blocks or shapes anywhere in a deck with one id make the editor refuse every edit.** It counts its ids up, so two people who add a slide at once both make `slide-4`. So what is added in the app gets an id nobody else can give (`coined`), with what points at it (`POINTERS`, by name, since a layout may be spelled like an id). In the shared document one id is therefore one thing, and a block there twice was moved by two people at once: it shows once. An agent's deck keeps its own ids, and only one that is taken changes.
- **A block that moves to another list is joined where it went** (`rehomed`), with what others wrote in it where it was. Joined list by list, a move is a deletion and a copy, and the words are lost. One gap is left: letters typed in the moment before somebody's move of that block arrives.
- **A slide holds its content by itself, by region (`start`, `top:end`) or as a list of blocks, and never two of those.** Where two people each pick another, all of it becomes blocks (`arranged`). A region holds a block like a list does, so every rule for blocks asks `isRegion` too. Left out, a valid deck lost the lines to such a block on opening.
- **Each slide holds its title, notes, blocks, shapes and look from the start, out of sight while they are empty** (`PARTS`), and the deck its sources, speakers and look. Put in when first used, two people's first blocks would each replace the other's.
- **A block holds one kind of content**, so one that two people turn into different things becomes one of the two. A mix of both is a deck the editor won't edit.
- **What points at something somebody else deleted goes with it** (`sound`): a line to a block, a shape held by one, a citation, an empty group.
- **A list without ids is matched by what became of each item** (`matched`), never by position. By position, a bullet nobody touched disappears when one person moves a bullet and another writes in one.
- **Nothing here may take time that grows with the square of the deck.** The API is one process, and a 58 KB deck once held everyone up for ten seconds.

**The slide editor is not ours and holds a deck of its own**, so [liveDeck.ts](../src/lib/liveDeck.ts) stands between it and the `LivePage`.

- **Each change is measured from `typed`**, the deck as the editor would report it with nothing new done, never from the deck everyone has. Measured from that one, an edit takes out whatever arrived since.
- **The editor drops a field that is open when the text or the place under it changes.** So others' changes go in around it, others' letters go into the field itself, and where its place would move everything waits until the edit ends.
- **The editor keeps the ids it gave as long as it is open** (`aliases`), and the deck has others for those. Renamed under it, it loses which slide is open, and the next letters land in the other person's. So what tells others where somebody is reads `SharedDeck.deck`, never the editor's own.
- **Others' changes wait during a press, a drag, an open menu and an upload** (`busy`). The editor knows a slide in those by its number or by the whole deck, so Delete in a menu took out another slide, and an upload was refused.
- **The selection is put back by id**, since the editor keeps it by place, where another block may stand by then.
- **A deck that is broken already takes any edit that leaves it no worse** (`mending`). The editor itself refuses all of them, and nobody could mend it.
- **Undo is the document's**, put over the editor's own, so it takes back only what was done here. Something moved to another list is another copy of it in the document, and undo would drop that copy with what others wrote in it since. So each such step keeps the deck from before and after it, and `step` puts the rest right once undo is done. It starts over after a long break, as the document does.

Each window shows the slide it is on and what is selected there, by id, as both move. [deckPeople.ts](../src/components/spaces/deckPeople.ts) draws people on the thumbnails and outlines around their selection. Following somebody goes to their slide, as soon as this editor shows it, and a click or a key ends it. An agent is on the slide it last changed.

## Canvases

**A canvas needs no Yjs.** Design already keeps one as a tree of values with ids, so an edit is a list of values set and deleted by path ([patch.rs](../../canvas/crates/carbon-canvas/src/patch.rs), [jsonPatch.mjs](../../cloud/jsonPatch.mjs), held to one fixture). The room numbers the edits ([documentRoom.mjs](../../cloud/documentRoom.mjs)) and everyone applies them in that order, so the one that arrived last wins a value two people set.

**This Mac's server sits in the room, never a window** ([canvases.rs](../src-tauri/src/pages_workspace/canvases.rs)). An agent works on a canvas with no window open, and the editor page may reload at any time. Three parts pass edits along:

1. The board draws into the library of `carbon-canvas`, as on any canvas.
2. [live.rs](../../canvas/crates/carbon-canvas/src/live.rs) in `carbon-canvas` compares that with what the room has, sends the difference and takes in the others'. It alone joins anything.
3. The seat in Carbon's server carries both ways, enters again after a break, and tells windows how things stand (`canvas_live`).

- **A number must be spelled one way everywhere.** Rust wrote `2048.0` where JavaScript writes `2048`, and two Macs corrected each other 1,800 times a second. Whole numbers go out as integers, and only what was drawn here is ever sent.
- **What the room has is written down after the canvas file, never before.** The other way round, a crash leaves others' layers looking deleted here.
- **`agreed.json` is the canvas as others have it, with nothing of what was drawn here.** Everything this computer still has to send is the difference between the two. An edit of one's own written into it too early is never sent, and one of theirs left out looks deleted here.
- **Coming back takes in all missed edits in one pass**, since laying out a large canvas once per edit took minutes. The room says in `welcome` which edit it last saved (`saved`).
- **A move never creates a layer.** Otherwise a layer one person deleted comes back empty when another's move of it arrives.
- **Empty maps are written out on both sides** (`whole` in [canvasShape.mjs](../../cloud/canvasShape.mjs), `spelled` in live.rs). Design leaves some out of the file, and two people who each add a first entry would each send a map that replaces the other's.
- The copy is in `canvas/shared/<workspace>/<id>/`, beside `agreed.json`. What was drawn with no board open, or offline, is sent when the workspace comes back. Where both sides set one value the later one shows, and the other is kept in the engine's `conflicts/`, as a canvas has no history in the workspace.
- A seat closes a minute after the last window or agent used it, once nothing waits to be sent. Windows say they are there every 20 seconds.
- **Comments are signed with the person's id** on the way out and read as your own on the way in. Each keeps the name it was sent under, or two computers knowing one person by two names would correct each other for ever.

**The room refuses an edit Design could not read**, since one bad value keeps everyone from opening the canvas. [canvasShape.mjs](../../cloud/canvasShape.mjs) checks what an edit touched, and a refused edit is undone whole. Limits on size, on steps and on how much of a workspace is open at once are at the top of [documentRoom.mjs](../../cloud/documentRoom.mjs) and [liveRooms.mjs](../../cloud/liveRooms.mjs).

### What others do on the board

**A person's state is `{page, sel, view, drag, size, follow, at}`**, ids and page points, 4096 characters at most. The editor makes all but the pointer ([people.rs](../../canvas/apps/design/src/people.rs)), the page around it adds that and sends at most 20 a second ([people.js](../../canvas/apps/web-editor/people.js)).

- **Pointers and outlines are drawn by the page over the canvas**, so a pointer moves with no new frame. The editor says where the outlined layers stand here, since this copy's layout is the one on screen.
- **A dragged layer travels as the place it should be at, never as a distance.** The edit that drops it and the word that the drag ended come by two roads, in either order. Measured against where the document has the layer, both orders land it once. Until the edit is here, a dropped layer waits two seconds where it was let go.
- Following glides to what that person sees. Moving the board, pressing in it or writing stops it, and so does the person being gone for four seconds.
- **Following somebody who follows leads to whoever that one follows**, and a circle stands still. Two boards that each fit the other's view would zoom out for ever.
- **A pointer that moves is never told to the editor.** Each word it hears costs it work, and the page draws pointers by itself.
- A canvas behind another view says it has no state, so the person is not listed while they look elsewhere.
- **Somebody with no state is not drawn as here.** It is a computer on which only an agent works. An agent has no page or pointer either: it is where the layers it last changed are. The editor already draws the agents of its own computer, so the page leaves those out.
