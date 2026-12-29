import { PEOPLE } from "./data";
import type { Dialog } from "./store";

export type Answer = { text: string; cites: { itemId: string; quote: string }[]; missing?: { label: string; dialog: Dialog }; person?: string };
const KNOWN: { match: RegExp; answer: Answer }[] = [
  { match: /steps|start a (session|thread)/i, answer: { text: "Three steps: pick a project, pick an agent and write a prompt. If the agent isn’t installed, Carbon says so before you write anything [1].",
    cites: [{ itemId: "canvas-c1", quote: "Three steps: pick a project, pick an agent, write a prompt." }] } },
  { match: /each other|worktree|collid/i, answer: { text: "Each session can work in its own Git worktree, with its own branch and files. You read what changed, then open the pull request [1].",
    cites: [{ itemId: "space-w5", quote: "Each session gets a worktree of its own." }] } },
  { match: /cost|price|pricing|plan|how much/i, answer: { text: "The app is free. Plus is $15 a month, Pro is $50 and Max is $100, with 10,000, 50,000 and 150,000 machine minutes [1]. An October launch plan still says $45 for Pro. That conflict is waiting for review.",
    cites: [{ itemId: "i-pricing", quote: "Pro is $50 a month with 50,000." }] } },
  { match: /compet|t3 code|orca|rival/i, answer: { text: "Four groups: the labs’ own apps, open-source ADEs such as T3 Code and Orca, cloud agents and design tools. The labs’ apps run one vendor’s agents [1]. We build for developers who run two or more agents at once [2].",
    cites: [{ itemId: "i-battle", quote: "The labs’ own apps run one vendor’s agents." }, { itemId: "i-icp", quote: "We build for developers who run two or more agents at once." }] } },
  { match: /refund/i, answer: { text: "Yes for the current month, without asking anyone. Anything older needs Elise’s approval [1].", cites: [{ itemId: "i-refund", quote: "Refund the current month without asking. Anything older needs Elise’s approval." }] } },
  { match: /onboard|set ?up|new team|team started/i, answer: { text: "Attach a project, pick an agent, then send a prompt in its own worktree [1]. Stay on the call until the first pull request is open.", cites: [{ itemId: "i-onboard", quote: "Attach a project first, then pick an agent, then send a prompt in its own worktree." }] } },
  { match: /intel|decid/i, answer: { text: "Carbon 0.1.8 is the last version for them. It keeps working, gets no more updates and stays on the download page [1].", cites: [{ itemId: "i-intel", quote: "Carbon 0.1.8 is the last version for Intel Macs." }] } },
  { match: /\bada\b|alder/i, answer: { text: "Ada Verhoeven leads engineering at Alder Street Robotics. Ada wrote our customer story, about going from six terminals to one window [1].", cites: [{ itemId: "i-story", quote: "We went from six terminals to one window." }] } },
  { match: /voice|sound|write|tone/i, answer: { text: "Short sentences, and one word for one thing. Describe what shipped, never what might [1].", cites: [{ itemId: "i-voice", quote: "Short sentences. One word for one thing." }] } },
];
export const SUGGESTED = ["What does Pro cost?", "Who do we compete with?", "Can I refund last month?", "How do agents stay out of each other’s way?", "How do I start a session?", "How many people visit our website?"];

/// What an agent finds. `has` says whether it may read an item, so a new Brain or a shared Atom knows less.
export function answerTo(question: string, has: (itemId: string) => boolean): Answer {
  const person = PEOPLE.find(p => question.includes(p.name));
  if (person && person.id !== "p-ada") return { text: `${person.name}: ${person.role} at ${person.company}. ${person.about} Last contact: ${person.last.toLowerCase()}.`, cites: [], person: person.id };
  const known = KNOWN.find(k => k.match.test(question));
  if (known?.answer.cites.some(c => has(c.itemId))) return known.answer;
  const visits = /visit|traffic|website/i.test(question);
  return { text: "The Brain doesn’t know. Nothing saved here answers that.", cites: [],
    missing: visits ? { label: "Connect PostHog to answer it", dialog: { kind: "app", service: "posthog" } } : { label: "Add a source that would know", dialog: { kind: "add" } } };
}
