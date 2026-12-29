import type { AreaId, Fact, Item, Source, Visibility } from "./data";
import { PROJECTS } from "./data";
import { reread } from "./spaces";

export type Canvas = { id: string; name: string; project: string; by: string; date: string; area: AreaId; pages: number; text: string };
const [APP, SITE] = PROJECTS.map(p => p.path);
/// The canvases in each project's own folder. The text is what the Brain reads off the board: frame names, words and comments.
export const BOARDS: Canvas[] = [
  { id: "c1", name: "New session", project: APP, by: "You", date: "18 Dec", area: "business", pages: 2, text: "Frame: New task. Three steps: pick a project, pick an agent, write a prompt.\nFrame: Agent not installed. Say so before anyone writes a prompt, and show the command to install it.\nComment from Lucas Huang: the branch and worktree pickers go away once a session exists." },
  { id: "c2", name: "Permission cards", project: APP, by: "Claude Code", date: "15 Dec", area: "playbooks", pages: 1, text: "Frame: Approval. Allow it once, always allow it or deny it.\nFrame: Question. The first choice takes focus, so Enter works." },
  { id: "c3", name: "Landing page, 2027", project: SITE, by: "Lucas Huang", date: "Yesterday", area: "business", pages: 2, text: "Frame: Hero. Code, design and every agent, in one workspace.\nFrame: Proof. Six terminals down to one window at Alder Street Robotics." },
  { id: "c4", name: "Brand board", project: SITE, by: "Lucas Huang", date: "3 Nov", area: "voice", pages: 1, text: "Black, white and gray. Color is for status only. Carbon Sans everywhere. The dotted sphere never sits on a photo." },
  { id: "c5", name: "Old hero ideas", project: SITE, by: "Codex", date: "9 Oct", area: "business", pages: 1, text: "Six headlines we did not use." },
];

export const CANVASES = "s-canvases";
const itemId = (board: Canvas) => `canvas-${board.id}`;
const reads = (source: Source, board: Canvas) => !!source.projects?.includes(board.project) && !source.except?.includes(board.id);
export const boardsIn = (source: Source) => BOARDS.filter(board => reads(source, board));
export const toItem = (board: Canvas, visibility: Visibility): Item => ({
  id: itemId(board), title: board.name, kind: "canvas", sourceId: CANVASES, area: board.area, date: board.date, visibility, by: board.by, passage: board.text, pages: board.pages,
});

/// Items and facts once the Brain reads the canvases `next` says.
export const follow = (state: { items: Item[]; facts: Fact[] }, next: Source, before?: Source) =>
  reread(state, boardsIn(next).map(b => toItem(b, next.visibility)), new Set(BOARDS.filter(b => !reads(next, b)).map(itemId)), next, before);
