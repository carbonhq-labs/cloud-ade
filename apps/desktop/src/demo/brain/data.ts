import type { Harness, Project } from "@/types/events";

/// The product, prices, roadmap and market figures are Carbon's own. The team besides its founder, the customers, their words and every count are made up.
export const COMPANY = "Carbon";
export const FOUNDER = "Matthieu Duchatellier";
export const PAGE = 400;

export type Visibility = "workspace" | "me" | "source";
export type AreaId = "business" | "customers" | "people" | "voice" | "playbooks" | "learnings";

export type Section = { title: string; hint: string; drafts?: { text: string; sourceId: string; quote: string }[] };
export type Area = { id: AreaId; label: string; description: string; sections: Section[]; readers: { name: string; look?: string; harness?: Harness; reads: number }[] };

export const AREAS: Area[] = [
  {
    id: "business", label: "Business", description: "What we sell, what it costs and why people pick us.",
    sections: [
      { title: "What we sell", hint: "The products and services customers pay for." },
      { title: "What it costs", hint: "Plans, prices and discounts." },
      { title: "Why customers choose us", hint: "What people say made them pick us.", drafts: [
        { text: "People pick Carbon because every agent sits in one window.", sourceId: "i-story", quote: "We went from six terminals to one window." },
        { text: "Design, documents and video sit beside the code, not in another app.", sourceId: "i-home", quote: "Design on a canvas and make documents and videos beside the code." },
      ] },
    ],
    readers: [{ name: "Sage", look: "carbon-blue", reads: 46 }, { name: "Dana", look: "tripod-teal", reads: 21 }, { name: "Claude Code", harness: "claude_code", reads: 12 }],
  },
  {
    id: "customers", label: "Customers", description: "Who buys from us, who we want next and who we lose to.",
    sections: [
      { title: "Who we target", hint: "The kind of customer we look for." },
      { title: "Who we compete with", hint: "Other options customers weigh us against.", drafts: [
        { text: "The labs’ own apps run one vendor’s agents. Carbon runs any of them.", sourceId: "i-battle", quote: "The labs’ own apps run one vendor’s agents." },
      ] },
    ],
    readers: [{ name: "Dana", look: "tripod-teal", reads: 33 }, { name: "Sage", look: "carbon-blue", reads: 18 }],
  },
  { id: "people", label: "People", description: "Everyone we work with, inside and outside the company.", sections: [], readers: [{ name: "Dana", look: "tripod-teal", reads: 9 }] },
  {
    id: "voice", label: "Voice", description: "How we sound when we write.",
    sections: [
      { title: "How we sound", hint: "Tone, length and the words we like." },
      { title: "Preferences and things to avoid", hint: "Phrases, claims and habits to leave out.", drafts: [
        { text: "Never promise a feature that hasn’t shipped.", sourceId: "i-voice", quote: "Describe what shipped, never what might." },
      ] },
    ],
    readers: [{ name: "Wren", look: "halo-pink", reads: 27 }],
  },
  {
    id: "playbooks", label: "Playbooks", description: "How we do recurring work, step by step.",
    sections: [
      { title: "How to do the work", hint: "Steps for work that comes back." },
      { title: "What good work looks like", hint: "Examples worth copying.", drafts: [
        { text: "A good first call ends with a pull request open.", sourceId: "i-onboard", quote: "Do not hang up before the first pull request is open. It is the best predictor of who stays." },
      ] },
    ],
    readers: [{ name: "Codex", harness: "codex", reads: 14 }, { name: "Dana", look: "tripod-teal", reads: 6 }],
  },
  {
    id: "learnings", label: "Learnings", description: "What we found out and what we decided.",
    sections: [
      { title: "What we have learned", hint: "Things that turned out to be true." },
      { title: "What we have decided", hint: "Decisions, with the reason." },
    ],
    readers: [{ name: "Claude Code", harness: "claude_code", reads: 19 }],
  },
];

/// Spaces' own kinds of file.
export type SpaceKind = "pages" | "slides" | "images" | "videos" | "audio" | "documents" | "code";
export type SourceKind = "spaces" | "canvases" | "website" | "sync" | "live" | "folder" | "uploads" | "notes" | "profile" | "import";
export type SourceStatus = "current" | "syncing" | "paused" | "problem" | "waiting" | "live";
export type Source = {
  id: string; name: string; kind: SourceKind; service?: string; detail: string;
  pages: number; target?: number; status: SourceStatus; updated: string; feeds: AreaId[];
  problem?: { text: string; next: string }; skipped?: { name: string; reason: string }[];
  scope?: string; visibility: Visibility; personal?: boolean; refresh?: string;
  /// Spaces alone: the kinds it reads.
  kinds?: SpaceKind[];
  /// Canvases alone: the projects it reads.
  projects?: string[];
  /// Files or canvases left out by hand.
  except?: string[];
};

export const SOURCES: Source[] = [
  { id: "s-notion", name: "Notion", kind: "sync", service: "notion", detail: "Whole workspace", scope: "Everything in Carbon HQ", pages: 182_400, target: 299_000, status: "syncing", updated: "Now", feeds: ["business", "customers", "playbooks", "learnings"], visibility: "workspace",
    skipped: [{ name: "Brand film, final cut.mov", reason: "Video isn’t read yet" }, { name: "Payroll 2026", reason: "Notion refused to share it" }] },
  { id: "s-site", name: "carbonhq.sh", kind: "website", detail: "Whole site", pages: 42, status: "current", updated: "Today", feeds: ["business", "voice"], visibility: "workspace", refresh: "Every day" },
  { id: "s-drive", name: "Google Drive", kind: "sync", service: "gdrive", detail: "3 folders", scope: "Sales, Legal, Board", pages: 24_600, status: "problem", updated: "Yesterday", feeds: ["customers", "learnings"], visibility: "source",
    problem: { text: "Google refused a read. The sign-in may have expired.", next: "Next try in 12 minutes" }, skipped: [{ name: "Usage export 2025–2026", reason: "Over Google’s 10 MB export limit" }] },
  { id: "s-uploads", name: "Uploads", kind: "uploads", detail: "38 files", pages: 18_240, status: "current", updated: "Today", feeds: ["business", "playbooks"], visibility: "workspace" },
  { id: "s-spaces", name: "Spaces", kind: "spaces", detail: "5 files", scope: "Pages, slides, images, videos and documents made in Carbon", pages: 21, status: "current", updated: "Just now", feeds: ["business", "voice", "playbooks"], visibility: "workspace", kinds: ["pages", "slides", "images", "videos", "documents"], except: [],
    skipped: [{ name: "Office tour.mp4", reason: "Nobody speaks in it, so only its title can be found" }] },
  { id: "s-canvases", name: "Canvas", kind: "canvases", detail: "4 canvases", scope: "Designs in carbon-app and carbon-site", pages: 6, status: "current", updated: "Just now", feeds: ["business", "voice", "playbooks"], visibility: "workspace", projects: ["/demo/carbon-app", "/demo/carbon-site"], except: ["c5"] },
  { id: "s-folder", name: "~/Documents/Contracts", kind: "folder", detail: "Folder on this Mac", pages: 6_310, status: "current", updated: "5 min ago", feeds: ["customers"], visibility: "me" },
  { id: "s-slack", name: "Slack", kind: "live", service: "slack", detail: "Read when an agent asks", pages: 0, status: "live", updated: "Read 14 times today", feeds: [], visibility: "workspace" },
  { id: "s-notes", name: "Notes", kind: "notes", detail: "Written by the team", pages: 61, status: "current", updated: "Today", feeds: ["learnings", "voice"], visibility: "workspace" },
];

export type ItemKind = "page" | "document" | "note" | "image" | "slides" | "video" | "audio" | "code" | "webpage" | "memory" | "canvas";
export type Item = {
  id: string; title: string; kind: ItemKind; sourceId: string; area: AreaId | null; date: string;
  visibility: Visibility; by: string; passage: string; isNew?: boolean; key?: boolean; moved?: boolean; pages?: number; versions?: { date: string; text: string }[];
};

export const ITEMS: Item[] = [
  { id: "i-pricing", title: "Pricing page", kind: "webpage", sourceId: "s-site", area: "business", date: "Today", visibility: "workspace", by: "Website", key: true, pages: 3, passage: "The app is free. Cloud plans add machines that run your agents. Plus is $15 a month with 10,000 machine minutes. Pro is $50 a month with 50,000. Max is $100 a month with 150,000." },
  { id: "i-home", title: "Home page", kind: "webpage", sourceId: "s-site", area: "business", date: "Today", visibility: "workspace", by: "Website", key: true, pages: 2, passage: "Carbon is a free, open-source workspace for coding agents. Run Claude Code, Codex, pi, fx and Grok Build side by side, on the subscriptions you already have. Design on a canvas and make documents and videos beside the code." },
  { id: "i-story", title: "Customer story: Alder Street Robotics", kind: "page", sourceId: "s-notion", area: "business", date: "18 Dec", visibility: "workspace", by: "Notion", isNew: true, pages: 4, passage: "We went from six terminals to one window. I can see what every agent changed before I merge it." },
  { id: "i-icp", title: "Who we build for, 2027", kind: "page", sourceId: "s-notion", area: "customers", date: "12 Dec", visibility: "workspace", by: "Notion", key: true, isNew: true, pages: 6, passage: "We build for developers who run two or more agents at once. Designers who code come second. Engineering teams come from mid 2027, once they can buy shared machines on one bill." },
  { id: "i-battle", title: "Competitor map, December", kind: "document", sourceId: "s-drive", area: "customers", date: "9 Dec", visibility: "source", by: "Google Drive", pages: 11, passage: "Four groups: the labs’ own apps, open-source ADEs, cloud agents and design tools. The labs’ own apps run one vendor’s agents. Open-source ADEs such as T3 Code and Orca are free and mostly stay with code." },
  { id: "i-voice", title: "Writing guide", kind: "note", sourceId: "s-notes", area: "voice", date: "2 Dec", visibility: "workspace", by: "Lucas Huang", key: true, pages: 1, passage: "Short sentences. One word for one thing. Describe what shipped, never what might. A page that promises a feature is a bug report waiting to happen.", versions: [{ date: "14 Nov", text: "Short sentences. One word for one thing. You can mention what ships next month." }] },
  { id: "i-onboard", title: "Getting a team started", kind: "page", sourceId: "s-notion", area: "playbooks", date: "28 Nov", visibility: "workspace", by: "Notion", key: true, pages: 5, passage: "Attach a project first, then pick an agent, then send a prompt in its own worktree. Do not hang up before the first pull request is open. It is the best predictor of who stays." },
  { id: "i-refund", title: "Refund rules", kind: "document", sourceId: "s-uploads", area: "playbooks", date: "20 Nov", visibility: "workspace", by: "Elise Rasinger", pages: 2, passage: "Refund the current month without asking. Anything older needs Elise’s approval." },
  { id: "i-intel", title: "Decision: Intel Macs stop at 0.1.8", kind: "note", sourceId: "s-notes", area: "learnings", date: "15 Dec", visibility: "workspace", by: "Ayush Dwivedi", isNew: true, pages: 1, passage: "Carbon 0.1.8 is the last version for Intel Macs. It keeps working there and gets no more updates. It stays on the download page." },
  { id: "i-market", title: "Market report, December", kind: "document", sourceId: "s-drive", area: "learnings", date: "10 Dec", visibility: "workspace", by: "Google Drive", isNew: true, pages: 32, passage: "61% of developers mix models, and 30% run two or more agents at once. Each agent sits in its own terminal, app and subscription." },
  { id: "i-contract", title: "Alder Street contract", kind: "document", sourceId: "s-folder", area: "customers", date: "1 Dec", visibility: "me", by: "You", pages: 9, passage: "Twelve months from 1 March 2026, renewed by email, with thirty days’ notice." },
  { id: "i-logo", title: "Logo, dark background", kind: "image", sourceId: "s-uploads", area: "voice", date: "3 Nov", visibility: "workspace", by: "Lucas Huang", pages: 1, passage: "The dotted sphere and the Carbon wordmark in white, on black. For dark backgrounds only." },
  { id: "i-offsite", title: "Offsite notes, Marseille", kind: "page", sourceId: "s-notion", area: null, date: "17 Dec", visibility: "workspace", by: "Notion", isNew: true, pages: 3, passage: "Dinner at eight. Ayush brings the projector. Ideas: shared Atoms, Windows and Linux out of beta, design alternatives." },
  { id: "i-invoice", title: "Scan 0412", kind: "document", sourceId: "s-uploads", area: null, date: "16 Dec", visibility: "workspace", by: "Elise Rasinger", isNew: true, pages: 1, passage: "Invoice 0412, Lumière Print, €340." },
];

export type Fact = { id: string; area: AreaId; section: string; text: string; itemId: string; quote: string; date: string; edited?: string; isNew?: boolean; from?: string };

export const FACTS: Fact[] = [
  { id: "f-worktree", area: "business", section: "What we sell", text: "Each session can work in its own worktree, so agents stay out of each other’s way.", itemId: "space-w5", quote: "Each session gets a worktree of its own.", date: "17 Dec" },
  { id: "f1", area: "business", section: "What we sell", text: "Carbon is a free, open-source workspace for coding agents.", itemId: "i-home", quote: "Carbon is a free, open-source workspace for coding agents.", date: "Today" },
  { id: "f2", area: "business", section: "What we sell", text: "It runs Claude Code, Codex, pi, fx and Grok Build on the subscriptions people already have.", itemId: "i-home", quote: "Run Claude Code, Codex, pi, fx and Grok Build side by side, on the subscriptions you already have.", date: "Today" },
  { id: "f-steps", area: "business", section: "What we sell", text: "Starting a session takes three steps: a project, an agent and a prompt.", itemId: "canvas-c1", quote: "Three steps: pick a project, pick an agent, write a prompt.", date: "18 Dec" },
  { id: "f3", area: "business", section: "What it costs", text: "The app is free. Plus costs $15 a month, with 10,000 machine minutes.", itemId: "i-pricing", quote: "Plus is $15 a month with 10,000 machine minutes.", date: "Today" },
  { id: "f4", area: "business", section: "What it costs", text: "Pro costs $50 a month, with 50,000 machine minutes.", itemId: "i-pricing", quote: "Pro is $50 a month with 50,000.", date: "Today" },
  { id: "f5", area: "customers", section: "Who we target", text: "We build for developers who run two or more agents at once.", itemId: "i-icp", quote: "We build for developers who run two or more agents at once.", date: "12 Dec", isNew: true },
  { id: "f6", area: "customers", section: "Who we target", text: "Designers who code come second. Engineering teams come from mid 2027.", itemId: "i-icp", quote: "Designers who code come second. Engineering teams come from mid 2027, once they can buy shared machines on one bill.", date: "12 Dec", isNew: true },
  { id: "f7", area: "voice", section: "How we sound", text: "We write short sentences and use one word for one thing.", itemId: "i-voice", quote: "Short sentences. One word for one thing.", date: "2 Dec" },
  { id: "f8", area: "playbooks", section: "How to do the work", text: "To get a team started: attach a project, pick an agent, then send a prompt in its own worktree.", itemId: "i-onboard", quote: "Attach a project first, then pick an agent, then send a prompt in its own worktree.", date: "28 Nov" },
  { id: "f9", area: "playbooks", section: "How to do the work", text: "Refund the current month without asking. Older refunds need Elise’s approval.", itemId: "i-refund", quote: "Refund the current month without asking. Anything older needs Elise’s approval.", date: "20 Nov" },
  { id: "f10", area: "learnings", section: "What we have learned", text: "Three developers in ten run two or more agents at once.", itemId: "i-market", quote: "61% of developers mix models, and 30% run two or more agents at once.", date: "10 Dec", isNew: true },
  { id: "f11", area: "learnings", section: "What we have decided", text: "Carbon 0.1.8 is the last version for Intel Macs.", itemId: "i-intel", quote: "Carbon 0.1.8 is the last version for Intel Macs.", date: "15 Dec", isNew: true },
];

export type Review =
  | { id: string; kind: "held"; area: AreaId; section: string; text: string; from: string; quote: string; why: string; date: string }
  | { id: string; kind: "conflict"; area: AreaId; section: string; question: string; options: { text: string; from: string; date: string; quote: string }[]; date: string }
  | { id: string; kind: "stale"; area: AreaId; section: string; text: string; from: string; why: string; date: string };

export const REVIEWS: Review[] = [
  { id: "r1", kind: "held", area: "customers", section: "Who we compete with", text: "Another workspace for agents is adding a design canvas in January.", from: "Email from a user", quote: "Heard someone else is shipping a canvas in January, worth knowing.", why: "It came from an outside email.", date: "Today" },
  { id: "r2", kind: "conflict", area: "business", section: "What it costs", question: "What does Pro cost?", date: "Today", options: [
    { text: "Pro costs $50 a month.", from: "Pricing page", date: "Today", quote: "Pro is $50 a month with 50,000." },
    { text: "Pro costs $45 a month.", from: "Launch plan, October", date: "8 Oct", quote: "Pro: $45 / month, billed yearly." },
  ] },
  { id: "r3", kind: "held", area: "learnings", section: "What we have learned", text: "Teams that open a pull request on day one stay twice as long.", from: "Thread: Churn by first week", quote: "Retention at 6 months: 81% with a pull request on day one, 39% without.", why: "An agent worked it out in a thread.", date: "Yesterday" },
  { id: "r4", kind: "stale", area: "voice", section: "How we sound", text: "We sign emails “The Carbon crew”.", from: "Email templates (deleted)", why: "The document it came from was deleted in Notion.", date: "14 Dec" },
];

export type PersonGroup = "Team" | "Customers" | "Prospects" | "Partners" | "Investors" | "Vendors";
export const GROUPS: PersonGroup[] = ["Team", "Customers", "Prospects", "Partners", "Investors", "Vendors"];
export type Person = { id: string; name: string; role: string; company: string; group: PersonGroup; last: string; knows: string[]; email?: string; private?: boolean; about: string; reportsTo?: string | null };

export const PEOPLE: Person[] = [
  { id: "p-founder", name: FOUNDER, role: "Founder", company: COMPANY, group: "Team", last: "Today", knows: ["Everyone"], about: "Runs the company.", reportsTo: null },
  { id: "p-lucas", name: "Lucas Huang", role: "Founding Designer", company: COMPANY, group: "Team", last: "Today", knows: ["Everyone"], about: "Designs the app and the website.", reportsTo: "p-founder" },
  { id: "p-ayush", name: "Ayush Dwivedi", role: "Founding Engineer", company: COMPANY, group: "Team", last: "Today", knows: ["Everyone"], about: "Builds the product.", reportsTo: "p-founder" },
  { id: "p-elise", name: "Elise Rasinger", role: "Founding Product Manager", company: COMPANY, group: "Team", last: "Today", knows: ["Everyone"], about: "Plans what gets built, and hears from users.", reportsTo: "p-founder" },
  { id: "p-ada", name: "Ada Verhoeven", role: "Engineering lead", company: "Alder Street Robotics", group: "Customers", last: "18 Dec", knows: ["Elise Rasinger", "You"], email: "ada@alderstreet.example", private: true, about: "Wrote the customer story. Renews in March." },
  { id: "p-jun", name: "Jun Hasegawa", role: "Owner", company: "Kitebird Studio", group: "Customers", last: "11 Dec", knows: ["Elise Rasinger"], about: "A design studio of four, asked for Japanese." },
  { id: "p-marta", name: "Marta Silva", role: "Head of engineering", company: "Estúdio do Mar", group: "Prospects", last: "16 Dec", knows: ["You"], email: "marta@estudiodomar.example", private: true, about: "Trying Carbon with two teams. Wants Windows out of beta." },
  { id: "p-omar", name: "Omar Haddad", role: "Partnerships", company: "Fernway", group: "Partners", last: "4 Dec", knows: ["Lucas Huang"], about: "Lists Carbon in the Fernway tool directory." },
  { id: "p-elle", name: "Elle Fontaine", role: "Partner", company: "Quay Ventures", group: "Investors", last: "30 Nov", knows: ["You"], about: "Follows the launch. Asks for numbers by the fifth." },
  { id: "p-luc", name: "Luc Marchal", role: "Account manager", company: "Lumière Print", group: "Vendors", last: "16 Dec", knows: ["Lucas Huang"], about: "Prints our launch stickers." },
];

const project = (name: string, icon: string, color: string): Project => ({ name, path: `/demo/${name}`, icon, color, space: null, folders: [], remote: null, pinned: false, lastSelected: new Date().toISOString() });
export const PROJECTS = [project("carbon-app", "command", "blue"), project("carbon-site", "globe", "orange")];

export type OrgAtom = { id: string; name: string; role: string; look: string; owner: string; isNew?: boolean };
export const ORG_ATOMS: OrgAtom[] = [
  { id: "a-sage", name: "Sage", role: "Keeps our docs in order", look: "carbon-blue", owner: "p-founder" },
  { id: "a-dana", name: "Dana", role: "Answers users", look: "tripod-teal", owner: "p-elise" },
  { id: "a-wren", name: "Wren", role: "Writes the newsletter", look: "halo-pink", owner: "p-lucas" },
];

export const ACCOUNTS = [
  { company: "Alder Street Robotics", plan: "Max", year: "$1,200", next: "Renews in March", link: "Stripe", read: "2 min ago" },
  { company: "Kitebird Studio", plan: "Pro", year: "$600", next: "Asked for Japanese", link: "HubSpot", read: "2 min ago" },
  { company: "Pawprint Games", plan: "Plus", year: "$180", next: "Out of machine minutes", link: "HubSpot", read: "2 min ago" },
  { company: "Mill Road Labs", plan: "Pro", year: "$600", next: "Payment failed twice", link: "Stripe", read: "2 min ago" },
];

export type PlanId = "Plus" | "Pro" | "Max";
export const PLANS: Record<PlanId, { price: number; pages: number; storage: number }> = {
  Plus: { price: 15, pages: 150_000, storage: 10 },
  Pro: { price: 50, pages: 1_500_000, storage: 100 },
  Max: { price: 100, pages: 3_000_000, storage: 250 },
};

export type ToolId = "claude_code" | "codex" | "cursor" | "gemini" | "claude" | "chatgpt" | "other";
export const TOOLS: { id: ToolId; name: string; way: "key" | "signin"; note: string }[] = [
  { id: "claude_code", name: "Claude Code", way: "key", note: "In a terminal" },
  { id: "codex", name: "Codex CLI", way: "key", note: "In a terminal" },
  { id: "cursor", name: "Cursor, Windsurf, VS Code", way: "key", note: "In an editor" },
  { id: "gemini", name: "Gemini CLI", way: "key", note: "In a terminal" },
  { id: "claude", name: "Claude", way: "signin", note: "Web, desktop and phone" },
  { id: "chatgpt", name: "ChatGPT", way: "signin", note: "Web and desktop" },
  { id: "other", name: "Any other MCP client", way: "key", note: "Address and key" },
];
export type Connected = { id: string; tool: ToolId; owner: string; access: "read" | "write"; reads: number; last: string; hint?: string };
export const CONNECTED: Connected[] = [
  { id: "k1", tool: "cursor", owner: "Ayush Dwivedi", access: "read", reads: 118, last: "10 min ago", hint: "…f41c" },
  { id: "k2", tool: "claude", owner: "You", access: "read", reads: 32, last: "Yesterday" },
];

export const LOG = [
  { who: "Lucas Huang", what: "edited “We write short sentences…”", when: "Today, 10:12" },
  { who: "Sage", what: "filed 12 items from Notion", when: "Today, 09:40" },
  { who: "Elise Rasinger", what: "added Refund rules", when: "20 Nov, 16:03" },
];

export const number = (n: number) => Math.round(n).toLocaleString("en-US");
export const short = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)} million` : number(n);
/// "1 page", "3 pages".
export const count = (n: number, one: string, many = `${one}s`) => `${number(n)} ${Math.round(n) === 1 ? one : many}`;

/// Apps the Brain can copy documents from. Every other app is read live.
export const SYNCED: Record<string, { label: string; follows: boolean; tree: { name: string; pages: number; children?: { name: string; pages: number }[] }[] }> = {
  notion: { label: "Notion", follows: false, tree: [
    { name: "Company", pages: 41_200, children: [{ name: "Handbook", pages: 320 }, { name: "Who we build for, 2027", pages: 6 }, { name: "Meeting notes", pages: 40_874 }] },
    { name: "Product", pages: 96_500, children: [{ name: "Specs", pages: 12_300 }, { name: "Research interviews", pages: 84_200 }] },
    { name: "Support", pages: 161_300, children: [{ name: "Getting a team started", pages: 5 }, { name: "Ticket archive", pages: 161_295 }] },
  ] },
  gdrive: { label: "Google Drive", follows: true, tree: [
    { name: "Sales", pages: 14_200, children: [{ name: "Competitor map, December", pages: 11 }, { name: "Proposals", pages: 14_189 }] },
    { name: "Legal", pages: 8_900 }, { name: "Board", pages: 1_500 }, { name: "Design archive", pages: 220_000 },
  ] },
  confluence: { label: "Confluence", follows: true, tree: [
    { name: "Engineering", pages: 380_000 }, { name: "Operations", pages: 620_000 }, { name: "Old wiki", pages: 940_000 },
  ] },
  dropbox: { label: "Dropbox", follows: true, tree: [{ name: "Recordings", pages: 32_000 }, { name: "Press", pages: 1_100 }] },
};
export const PERSONAL = ["gmail", "calendar"];
/// Apps that know who the customers are and what they pay, so they fill the Accounts table.
export const CUSTOMER_APPS = ["hubspot", "stripe", "salesforce", "attio", "close", "folk", "highlevel", "paypal", "square", "gocardless", "razorpay"];
