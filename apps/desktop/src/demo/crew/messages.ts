import type { Lookup } from "./connections";
import type { Output } from "./outputs";
import { handoffJob } from "./model";

export type Message = { text: string; mine?: boolean; ids?: number[]; answer?: string; files?: boolean; attachments?: Output[]; replay?: boolean; quote?: string; lookup?: Lookup };

const ask = (text: string): Message => ({ text, mine: true });
const reply = (text: string, ids?: number[]): Message => ({ text, ids });

export const reviewHistory: Message[] = [
  reply("I found 24 checks for the desktop release. I’ll keep simulator work on Mac mini and split the rest between this Mac and the build server."),
  ask("Start with the things that could lose someone’s work."),
  reply("I’ll start with unsent drafts, queued prompts and session recovery. I’ll also check what happens if a file upload stops halfway through.", [1, 2, 3, 5]),
  ask("Can we keep using this Mac while that runs?"),
  reply("Yes. I’ll keep the heavier builds off this Mac. The crew can run up to eight checks at once across all three machines."),
  { text: "Which revision should the crew test?", answer: "Pin every check to 8a3c21f" },
  reply("Each thread now has the same revision. I’ll flag any result that comes back from a different commit."),
  ask("For the drafts one, try quitting with a message half written and an attachment still uploading."),
  reply("I sent that case to the drafts thread. It will compare the restored text, cursor position and attachment against the original draft.", [2]),
  ask("What happens when the connection drops after I press send?"),
  reply("There are two cases. The server might have accepted the message before the connection dropped, or it might never have seen it. I’ll check that reconnecting delivers exactly one copy in both cases.", [1, 5]),
  ask("Any early results?"),
  reply("Quick open, branch comparison and inline comments passed. I’m still waiting on the recovery checks.", [12, 15, 16]),
  ask("Did quick open include files from another project?"),
  reply("That check covered switching files inside one project. Cross-project search has its own thread, so I’ll keep those results separate.", [9]),
  ask("Have someone check the keyboard shortcuts without a mouse. Include a second window."),
  reply("I split that into two checks on Mac mini. One follows keyboard focus through the workspace. The other opens a second window and checks which window receives the shortcut.", [7, 8]),
  ask("How’s the sidebar looking?"),
  reply("The unread badge stayed on the right thread after a reorder. Opening a different thread left the badge alone. Both checks passed.", [14]),
  ask("I care more about the updater than the remaining UI checks. Can you run it now?"),
  reply("The updater is running on Mac mini. It starts with the previous build, installs the candidate and checks that the same workspace reopens.", [6]),
  ask("Leave the rest running. Only interrupt me if you need a decision."),
  reply("I’ll collect routine results here and bring you any blockers together."),
  reply("The simulator quit before the updater reached its first assertion. I saved the crash log. We still don’t know whether the update works.", [6]),
  ask("Was that the same machine running the keyboard checks?"),
  reply("Yes. The keyboard checks are still running on Mac mini. They use separate windows and don’t depend on the simulator."),
  ask("Can we retry without disturbing those?"),
  reply("A clean simulator should take about four minutes. It won’t restart Mac mini or stop the other checks."),
  reply("Codex Personal just reached its limit on the build server. Six threads paused with their checkouts intact.", [0, 1, 2, 3, 4, 5]),
  ask("For those six, what would switching change?"),
  reply("Only the subscription. They’d stay on the build server with the same model, branch and working files. Codex Work has 76% left. Waiting for Personal is also an option."),
  ask("How many can actually resume right now?"),
  reply("Three slots are free. If you switch all six to Work, three can resume immediately and the others will start as slots open."),
  ask("Where does that leave the release?"),
  reply("**12 of 24 checks passed.** Five are still running. Six need a subscription decision, and the updater needs a clean run. I’d wait for the recovery checks before shipping."),
];

export const githubHistory: Message[] = [
  ask("Check the TypeScript SDK on $github. Compare the repository and latest release, then try a tag that doesn’t exist."),
  { text: "GitHub returned the repository and release. Only the test tag was missing.", lookup: "release" },
];

export const connectionHistory: Message[] = [
  ask("Can you check $gmail on the build server?"),
  { text: "I checked which connections this machine can use.", lookup: "disconnected" },
  ask("Use $gmail on the connected machine. Count up to three notifications and try a made-up subject. Keep messages private."),
  { text: "The first search reached the limit. The second returned no matches.", lookup: "gmail" },
  ask("Now try the same test phrase in $drive and $calendar."),
  { text: "Drive found no matches. I couldn’t check Calendar on this machine.", lookup: "combined" },
  ask("Check the same phrase on the build server. What can you search without MCP?"),
  { text: "The built-in GitHub app returned 50 pull requests. None of their titles, branches, repositories or authors matched the phrase. I didn’t search their descriptions.", attachments: ["access"] },
];

export const handoffHistory: Message[] = [
  reply("I’ll use the retry example that ships with HandoffSDK. I started one thread on this Mac to keep the script, guide and tests together.", [handoffJob.id]),
  { text: "What should the summary print?", answer: "JSON" },
  ask("I want someone to understand why the last agent stopped without reading the whole transcript."),
  reply("I’ll include the goal, the next step and the final message. The rest of the conversation can be summarized by counting messages from each side."),
  ask("What would that tell me for the bundled task?"),
  reply("The agent was fixing HTTP retries. The last failing request returned `429` with a `Retry-After` header. The next step is to review the staged diff and run the retry tests."),
  ask("Can I use the example on a plane?"),
  reply("Yes. Node reads the file locally. The service names are just part of the task description. There’s no sign-in, install or network call."),
  ask("Make the first command in the guide something I can paste straight into a terminal."),
  reply("From the checkout root, run `node examples/summarize.mjs`. I put that first and moved the import example below the sample output."),
  ask("What about a brand new task with no messages?"),
  reply("It returns zero counts and a null last message. I added a test for that case, alongside the normal example and an invalid file."),
  ask("What happens if I pipe a bad file into another tool?"),
  reply("The script exits with code 1 and leaves stdout empty. The error goes to stderr, so the next tool never receives a partial summary."),
  ask("Show me what someone opening the quickstart will see. Leave the changes uncommitted."),
  { text: "The example runs offline. It found two messages and three requested services. All three tests passed.", ids: [handoffJob.id], files: true },
  ask("Can I see the conversation without opening the JSON?"),
  reply("I made a local viewer with Summary and Messages tabs. I’ll try it with the sample task."),
  ask("Also check what happens when search finds nothing. Clearing it should keep my role filter."),
  reply("The first run left text in the search box. The test sent the wrong shortcut. I corrected the test and ran it again."),
  { text: "27 checks passed. Three were skipped, including selecting an option with the native mouse menu.", attachments: ["checks", "csv"] },
  ...githubHistory,
  ask("Can you draw the flow, check it against the viewer and leave a Page for whoever picks this up?"),
  { text: "I mapped the steps from the task file to the retry tests.", attachments: ["canvas"] },
  { text: "I filtered by role, tried a search with no matches and cleared it. The selected role stayed in place.", attachments: ["browser"] },
  { text: "I put the failing response and next steps in the handoff. The public API should stay unchanged.", attachments: ["page-0"] },
];
