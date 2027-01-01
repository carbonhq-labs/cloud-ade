# Live editing

Items at the Workspace level of Spaces are edited together (#450). Pages come first, then canvases, then slides. Personal items have one owner and none of this.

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

Everyone on the page is drawn in its bar, the reader first. The room tells each window who it is (`you`). Clicking somebody follows their view, which travels as the block at the top of their window and how far into it, since two windows wrap text differently. Scrolling or typing stops it. An agent has no view, so it is followed by where it last wrote. `carbon pages --workspace` names the agent behind an edit, and it stays in the room for a while after one.

## Offline, the latest wins

After a break of more than ten seconds, or in a room with another epoch, the two sides are joined by paragraph. Where both changed the same one, **the version written last is shown and nobody is asked**. The other goes into the page's history first. When a paragraph was written is kept beside the draft, and by the service from its versions, with the two clocks compared.

A room that cannot be reached is gone round: after 12 seconds the same text goes to `catchUp` over HTTP. It carries the seat and how many of its edits the base holds. Where the room took more than that, the service only answers how many (`held`), and the app asks again from there. Without it, the start of a sentence that did arrive is added beside the whole of it.
