export const servers = [
  { name: "github", scope: "project" },
  { name: "gmail", scope: "plugin" },
  { name: "drive", scope: "plugin" },
  { name: "calendar", scope: "plugin" },
  { name: "notion", scope: "plugin" },
  { name: "slack", scope: "plugin" },
];
export const serverNames = servers.map(server => server.name);
export type Lookup = "release" | "missing" | "timeout" | "gmail" | "drive" | "calendar" | "combined" | "notion" | "slack" | "disconnected";
export function lookupFor(text: string): Lookup | undefined {
  if (/\bthreads?\b/i.test(text) && /\b(start|launch|spawn|run)\b/i.test(text)) return;
  if (/\bslack\b/i.test(text)) return "slack";
  if (/\bnotion\b/i.test(text)) return "notion";
  if (/\b(gmail|inbox)\b/i.test(text)) return /disconnect|not connected/i.test(text) ? "disconnected" : "gmail";
  if (/\bdrive\b/i.test(text)) return /\bcalendar\b/i.test(text) ? "combined" : "drive";
  if (/\bcalendar\b/i.test(text)) return "calendar";
  if (!/\b(github|mcp)\b/i.test(text)) return;
  if (/timeout|timed out/i.test(text)) return "timeout";
  return /missing|no-such|404/i.test(text) ? "missing" : "release";
}

export const repo = { owner: "modelcontextprotocol", repo: "typescript-sdk" };
export const url = "https://github.com/" + repo.owner + "/" + repo.repo;
export const tag = "v2.6.0";
export const missing = "atom-demo-no-such-release";
export const release = url + "/releases/tag/" + tag;
export const releaseNotes = `| Repository | Release |
| --- | --- |
| modelcontextprotocol/typescript-sdk | ${tag} |
| Public · TypeScript | 17 Dec 2026 |

The requested tag \`${missing}\` returned 404. The repository itself was readable.`;

export const mailNotes = `| Gmail search | Matches | More available |
| --- | --- | --- |
| Recent notifications | 3 of 3 requested | Yes |
| Exact test subject | 0 | No |

Only message IDs were requested. Spam and trash were excluded.`;
export const driveRow = "| Drive | 0 matches | Search complete |";
export const calendarRow = "| Calendar | Not run | Not connected |";
export function googleNotes(lookup: Lookup) {
  if (lookup === "gmail") return mailNotes;
  const rows = [lookup !== "calendar" && driveRow, lookup !== "drive" && calendarRow];
  return "| Connection | Result | Status |\n| --- | --- | --- |\n" + rows.filter(Boolean).join("\n");
}
