export type Category = "Support" | "Sales" | "Marketing" | "Operations" | "Engineering";
export const CATEGORIES: Category[] = ["Support", "Sales", "Marketing", "Operations", "Engineering"];
export type Template = {
  id: string; name: string; look: string; category: Category; summary: string; instructions: string;
  routines: string[]; may: string[]; asks: string[]; apps: { id: string; label: string; needed: boolean }[]; from?: string[];
};
export const TEMPLATES: Template[] = [
  { id: "t-tide", name: "Tide", look: "elbow-blue", category: "Support", summary: "Drafts a reply to every customer question, from what the Brain knows.", instructions: "Read each new conversation. Check the Brain for the answer. Draft a reply in our voice, and hand it to a person when the Brain doesn’t know.", routines: ["Every 15 minutes: look for new conversations"], may: ["Read conversations", "Read the Brain"], asks: ["Sending a reply"], apps: [{ id: "intercom", label: "Intercom", needed: true }, { id: "slack", label: "Slack", needed: false }] },
  { id: "t-beacon", name: "Beacon", look: "spindle-orange", category: "Sales", summary: "Prepares a one-page brief before every sales call.", instructions: "An hour before each call, collect what we know about the company and the people coming. End with three questions worth asking.", routines: ["Weekdays at 8:00: find today’s calls"], may: ["Read the calendar", "Read the Brain"], asks: ["Changing a deal"], apps: [{ id: "calendar", label: "Google Calendar", needed: true }, { id: "hubspot", label: "HubSpot", needed: false }] },
  { id: "t-ledger", name: "Ledger", look: "octa-green", category: "Operations", summary: "Chases failed payments and says what came back.", instructions: "List failed payments. Draft a friendly note for each. Report the total each Friday.", routines: ["Every day at 9:00: check failed payments"], may: ["Read payments"], asks: ["Sending a note", "Retrying a payment"], apps: [{ id: "stripe", label: "Stripe", needed: true }] },
  { id: "t-quill", name: "Quill", look: "halo-violet", category: "Marketing", summary: "Turns what shipped into a post in your voice.", instructions: "Each week, read what merged. Pick what customers would notice. Write a short post that follows our writing guide.", routines: ["Mondays at 9:00: write a draft"], may: ["Read the Brain", "Read merged work"], asks: ["Publishing"], apps: [{ id: "github", label: "GitHub", needed: true }] },
  { id: "t-sieve", name: "Sieve", look: "tripod-red", category: "Engineering", summary: "Sorts new errors and starts a thread for the ones that matter.", instructions: "Group new errors by cause. Ignore known noise. For the rest, say who is affected and start a thread.", routines: ["Every hour: read new errors"], may: ["Read errors", "Start threads"], asks: ["Closing an error"], apps: [{ id: "sentry", label: "Sentry", needed: true }, { id: "linear", label: "Linear", needed: false }] },
  { id: "t-minute", name: "Minute", look: "twin-teal", category: "Operations", summary: "Turns meetings into decisions the Brain can keep.", instructions: "After each meeting, list decisions and who owns what. Propose each decision to the Brain.", routines: ["After every meeting: read the notes"], may: ["Read meeting notes", "Suggest facts"], asks: ["Assigning work"], apps: [{ id: "granola", label: "Granola", needed: true }] },
];
export type Team = { id: string; name: string; summary: string; members: string[]; handoff: string };
export const TEAMS: Team[] = [
  { id: "g-care", name: "Customer care", summary: "Answers questions, chases payments and keeps what was decided.", members: ["t-tide", "t-ledger", "t-minute"], handoff: "Tide passes billing questions to Ledger. Minute keeps what the team decides." },
  { id: "g-growth", name: "Growth", summary: "Prepares calls and tells the world what shipped.", members: ["t-beacon", "t-quill"], handoff: "Beacon tells Quill which questions customers keep asking." },
];
export const CHATS = [
  { id: "c1", title: "Weekly numbers for the board", from: "ChatGPT", times: 9 }, { id: "c2", title: "Format the metrics table", from: "ChatGPT", times: 6 },
  { id: "c3", title: "Rewrite this for a designer", from: "Claude", times: 14 }, { id: "c4", title: "Gift ideas for my sister", from: "ChatGPT", times: 1 },
];
