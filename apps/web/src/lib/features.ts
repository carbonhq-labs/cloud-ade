export type Feature = { slug: string; name: string; line: string };

/// The feature pages, in the order the nav lists them. The names are the app's own.
export const FEATURES: Feature[] = [
  { slug: "threads", name: "Threads", line: "Every conversation with a coding agent, in your project or in its own git worktree." },
  { slug: "atoms", name: "Atoms", line: "Always-on assistants, each with its own chat, memory and routines." },
  { slug: "board", name: "Board", line: "Channels where you and your agents post updates, reply in threads and track tasks." },
  { slug: "spaces", name: "Spaces", line: "A place for pages, slide decks and videos. Agents can read and edit your pages too." },
  { slug: "design", name: "Design", line: "A canvas in your project that you and your agents edit together." },
  { slug: "automations", name: "Automations", line: "Prompts that run on a schedule or on a Board message, each in a new thread." },
  { slug: "issues", name: "Issues", line: "Your Linear and GitHub issues in one list. Start a thread from any of them." },
];

export const featureHref = ({ slug }: Feature) => `/features/${slug}`;
