import { SITE } from "@/lib/links";

const DOCS = `${SITE}/docs`;

/// Carbon's side of every table. Change a fact here and each page follows.
const CARBON = {
  status: "In active development. 0.1.9 shipped on 28 December 2026.",
  platforms: "macOS on Apple silicon, and Linux. Windows 11 is in beta.",
  agents: "Claude Code, Codex, pi, fx, Grok Build and Mistral Vibe. More through the Agent Client Protocol.",
  accounts: "Your own agent logins, subscriptions and API keys. Carbon has no model of its own.",
  isolation: "Optional Git worktree for each session",
  closing: "On a Mac, agents keep working after you quit the app.",
  editor: "Read-only file viewer. Files open in the editor you choose.",
  review: "Changes per turn, branch diffs and history. Diffs are read-only.",
  prs: "GitHub checks, reviews and comments, with ready-for-review and merge",
  orchestration: "Agents can start and message other sessions. Crew shows them together.",
  issues: "Linear and GitHub",
  cloud: "Not generally available. Agents run on your machine or your own server.",
  remote: "Your own Linux server over SSH, or another Mac",
  phone: "iPhone app in early access. No Android app.",
  schedule: "Automations, in early access",
  assistants: "Atoms, in early access: assistants with memory and routines",
  design: "Design canvas with editable web layers, in early access. On a Mac it needs macOS 26.",
  documents: "Pages, slide decks and recordings in Spaces, in early access",
  browser: "Built-in browser for each session, which the agent can use",
  simulator: "iOS simulator beside the chat, on a Mac with Xcode",
  price: "Free to download. You pay your agent providers directly.",
  licence: "An open-source edition is published separately under Apache-2.0.",
} as const;

export type RowKey = keyof typeof CARBON;

export const ROW_LABELS: Record<RowKey, string> = {
  status: "Status",
  platforms: "Desktop platforms",
  agents: "Agents",
  accounts: "Models and billing",
  isolation: "Separate checkouts",
  closing: "When you close the app",
  editor: "Editing code yourself",
  review: "Reviewing changes",
  prs: "Pull requests",
  orchestration: "Agents running agents",
  issues: "Issue trackers",
  cloud: "Hosted cloud agents",
  remote: "Other machines",
  phone: "Phone apps",
  schedule: "Scheduled work",
  assistants: "Long-lived assistants",
  design: "Design",
  documents: "Documents",
  browser: "Browser",
  simulator: "Mobile simulators",
  price: "Price",
  licence: "Licence",
};

/// What Carbon's cells rest on, linked under every table.
export const CARBON_SOURCES: Source[] = [
  { label: "Supported agents", url: `${DOCS}/using-carbon/agents` },
  { label: "Install", url: `${DOCS}/get-started/install` },
  { label: "Reviewing work", url: `${DOCS}/using-carbon/reviewing-work` },
  { label: "Remote access", url: `${DOCS}/reference/remote-access` },
  { label: "Roadmap", url: `${SITE}/roadmap` },
];

export const NO_LICENCE = "No open-source licence documented";

export type Source = { label: string; url: string };

/// One competitor fact and the keys of the sources that back it.
export type Row = { key: RowKey; them: string; source: string | string[] };

export type Comparison = {
  slug: string;
  name: string;
  /// The name inside a sentence, where the full one reads badly.
  short?: string;
  /// The table's column heading, where the name is too loose.
  column?: string;
  title: string;
  description: string;
  heading: string;
  intro: string;
  hub: string;
  /// ISO date the facts below were last read on the vendor's own pages.
  checked: string;
  pickThem: string;
  pickCarbon: string;
  rows: Row[];
  differences: { title: string; body: string }[];
  chooseThem: string[];
  moving: { title: string; steps: string[] };
  faq: { question: string; answer: string }[];
  sources: Record<string, Source>;
};

const T3_DOCS = "https://github.com/pingdotgg/t3code/blob/main/docs/user";
const GROK_DOCS = "https://docs.grok.com/build/agents-window";

export const COMPARISONS: Comparison[] = [
  {
    slug: "conductor",
    name: "Conductor",
    title: "Carbon vs Conductor after the Meta deal",
    description:
      "Conductor joined Meta and is still being developed. Compare it with Carbon on platforms, agents, cloud workspaces, review and price, and see who should switch.",
    heading: "Carbon or Conductor?",
    intro:
      "Conductor joined Meta in November 2026. It first said its cloud workspaces would close, then said plans had changed. The app still works and still ships updates, so nobody has to move. This page is for people deciding whether to.",
    hub: "For Mac users weighing up what to do after the Meta deal.",
    checked: "2027-01-02",
    pickThem: "You want hosted cloud workspaces, or you review by commenting on lines in a diff.",
    pickCarbon:
      "You want local agents that keep working after you quit the app, you use Linux, or you want design and documents beside your code.",
    rows: [
      { key: "status", them: "Part of Meta since November 2026. 0.107.1 shipped on 21 December 2026.", source: ["announcement", "changelog"] },
      { key: "platforms", them: "macOS. Not available for Windows or Linux yet.", source: "install" },
      {
        key: "agents",
        them: "Claude Code, Codex, Cursor, OpenCode, Muse Code and Antigravity",
        source: "providers",
      },
      {
        key: "closing",
        them: "Local sessions end when you close the app or shut down the Mac. Cloud sessions continue.",
        source: "cloudFaq",
      },
      { key: "cloud", them: "Cloud workspaces on Pro, Teams and Enterprise plans, for GitHub repositories", source: "cloudFaq" },
      { key: "review", them: "Diff viewer where you comment on changed lines and send them to the agent", source: "review" },
      { key: "orchestration", them: "Conductors: a long-running chat that runs other agents", source: "changelog" },
      { key: "issues", them: "GitHub and Linear", source: "issues" },
      { key: "phone", them: "iOS app, with remote control of your Mac", source: "changelog" },
      { key: "design", them: "Not documented", source: "docs" },
      { key: "price", them: "The FAQ calls it a free tool. Cloud workspaces need a Pro, Teams or Enterprise plan.", source: ["faq", "cloudFaq"] },
      { key: "licence", them: NO_LICENCE, source: "docs" },
    ],
    differences: [
      {
        title: "When you quit the app",
        body: "In Conductor, a local session ends when you close the app. To keep an agent going, you run it in a cloud workspace. In Carbon, local sessions belong to a background server on your Mac. Quit the app and the agents keep working, as long as the Mac stays awake. For work that should outlast the Mac, connect your own Linux server.",
      },
      {
        title: "Whose machines do the work",
        body: "Conductor can host the work for you. Its cloud workspaces run in sandboxes it manages, and it stores those chats on its servers. Carbon has no generally available cloud. You bring the Mac or the server, which is more setup and leaves the machine under your control.",
      },
      {
        title: "Where the agents come from",
        body: "Conductor bundles its own copies of Claude Code, Codex and Muse Code, to keep them compatible. Carbon bundles none. It runs the CLIs you installed, with the login they already have.",
      },
      {
        title: "More than code",
        body: "Carbon also has a design canvas, Markdown pages and slide decks that agents can edit. All of these are in early access. We found no equivalent in Conductor’s docs.",
      },
    ],
    chooseThem: [
      "You want cloud workspaces you don’t have to set up or host.",
      "You use Cursor, OpenCode or Muse Code as a main agent and want it built in.",
      "You review by leaving comments on changed lines. Carbon’s diffs are read-only.",
      "You want to steer your Mac from an iOS app today. Carbon’s iPhone app is in early access.",
      "It already fits how you work, and the change of owner doesn’t bother you.",
    ],
    moving: {
      title: "Trying Carbon without leaving",
      steps: [
        "Push the branches you care about. Both apps work on ordinary Git repositories, so your code moves with Git.",
        "If a project lives in a Conductor cloud workspace, use its Transfer to local option first.",
        "Want a copy of your chats? Conductor has Export data under Settings → Account. Carbon doesn’t document a way to import them.",
        "Install the agent CLIs you use and sign in. Carbon uses those, not Conductor’s bundled copies.",
        "Attach the repository in Carbon and run your next task there. Keep Conductor for work in progress.",
      ],
    },
    faq: [
      {
        question: "Is Conductor shutting down?",
        answer:
          "No. Its announcement first said cloud workspaces would close, and now says plans have changed and development continues. Its FAQ says Conductor will keep working as normal.",
      },
      {
        question: "Can I use the same Claude and ChatGPT subscriptions?",
        answer:
          "Yes. Carbon runs the Claude Code and Codex CLIs on your machine, signed in with your own accounts.",
      },
      {
        question: "Does Carbon have cloud workspaces?",
        answer:
          "None that are generally available. You can connect your own Linux server over SSH and run sessions there.",
      },
    ],
    sources: {
      announcement: { label: "Conductor: joining Meta", url: "https://www.conductor.build/announcement" },
      changelog: { label: "Conductor changelog", url: "https://www.conductor.build/changelog" },
      faq: { label: "Conductor FAQ", url: "https://www.conductor.build/docs/faq" },
      install: { label: "Conductor: installation", url: "https://www.conductor.build/docs/installation" },
      providers: { label: "Conductor: providers", url: "https://www.conductor.build/docs/guides/providers" },
      cloudFaq: { label: "Conductor: cloud FAQ", url: "https://www.conductor.build/docs/cloud/faq" },
      review: { label: "Conductor: review and merge", url: "https://www.conductor.build/docs/guides/review-and-merge" },
      issues: { label: "Conductor: from issue to PR", url: "https://www.conductor.build/docs/guides/issue-to-pr" },
      docs: { label: "Conductor docs", url: "https://www.conductor.build/docs" },
      press: {
        label: "SiliconANGLE on the Meta deal",
        url: "https://siliconangle.com/2026/11/04/meta-acquires-ai-coding-startup-conductor-whose-app-runs-several-coding-agents-at-once/",
      },
    },
  },
  {
    slug: "claude-code-desktop",
    name: "Claude Code desktop",
    short: "Claude’s app",
    column: "Claude desktop, Code tab",
    title: "Carbon vs Claude Code desktop",
    description:
      "Keep Claude Code and your Claude plan in either app. Compare the Code tab in Claude’s desktop app with Carbon on agents, review, cloud sessions, phones and price.",
    heading: "Carbon or Claude Code on desktop?",
    intro:
      "Both run Claude Code on your own Claude plan. The Code tab in Claude’s desktop app is made by Anthropic and built around Claude. Carbon runs the Claude Code CLI on your machine and puts Codex, Grok Build and other agents beside it.",
    hub: "For Claude Code users who may want a second agent in the same window.",
    checked: "2027-01-02",
    pickThem: "Claude is the only agent you use, or you want Anthropic’s cloud sessions and phone apps.",
    pickCarbon:
      "You want to keep Claude Code and your plan, and run Codex, Grok Build or other agents in the same place.",
    rows: [
      { key: "agents", them: "Claude Code", source: "desktop" },
      {
        key: "accounts",
        them: "Your Claude plan. Bedrock, Google Cloud, Foundry and gateways need their own setup.",
        source: "availability",
      },
      {
        key: "platforms",
        them: "macOS on Intel and Apple silicon, and Windows on x64 and ARM64. Linux is in beta for Ubuntu and Debian.",
        source: "linux",
      },
      { key: "isolation", them: "Optional Git worktree for each session", source: "desktop" },
      { key: "review", them: "Diff view with comments on lines, and a built-in code review command", source: "desktop" },
      { key: "prs", them: "Watches GitHub checks, and can fix failures and merge when ready", source: "desktop" },
      { key: "cloud", them: "Cloud sessions that run on Anthropic’s machines", source: "desktop" },
      { key: "remote", them: "SSH sessions on your own machines", source: "desktop" },
      { key: "phone", them: "iOS and Android, with Remote Control of local sessions", source: "mobile" },
      {
        key: "schedule",
        them: "Local tasks run while the app is open and the computer is awake. Cloud tasks run without it.",
        source: "schedule",
      },
      { key: "simulator", them: "iOS Simulator pane on macOS", source: "simulator" },
      { key: "documents", them: "Claude plans include Claude Design, Slides and Docs", source: "pricing" },
      {
        key: "price",
        them: "Claude Code is included from Pro: $20 a month, or $17 a month billed yearly.",
        source: "pricing",
      },
      { key: "licence", them: NO_LICENCE, source: "desktop" },
    ],
    differences: [
      {
        title: "One agent or several",
        body: "Claude’s app runs Claude. In Carbon each session picks its agent, so Claude Code can write a change while Codex reviews it in a session of its own. An agent can also start that second session itself.",
      },
      {
        title: "Features Anthropic builds in",
        body: "Anthropic builds both the app and the agent. Computer use, cloud sessions and automatic pull request fixes are part of its desktop app. Carbon draws what the Claude Code CLI reports, so features that live only in Anthropic’s app are not in Carbon.",
      },
      {
        title: "Your setup carries over",
        body: "Carbon starts the Claude Code CLI on your machine, so your CLAUDE.md files, skills and MCP servers are the ones you have now. Both apps put worktrees in the same .claude/worktrees folder of your project.",
      },
      {
        title: "Work that isn’t code",
        body: "Claude’s plans include Claude Design, Slides and Docs. Carbon’s design canvas saves files in your repository, where any of your agents can edit them. Its pages and slides live on your machine. All of these are in early access in Carbon.",
      },
    ],
    chooseThem: [
      "You only use Claude and want everything Anthropic ships for it.",
      "You want to start work in the cloud and close your laptop.",
      "You need a stable Windows app. Carbon for Windows is in beta.",
      "You want Android, or a phone app that is out of early access.",
      "You comment on lines while reviewing a diff. Carbon’s diffs are read-only.",
    ],
    moving: {
      title: "Using both with one Claude plan",
      steps: [
        "Install the Claude Code CLI if you only have the desktop app, then run claude auth login.",
        "Attach your project in Carbon. Claude Code reads the same CLAUDE.md, skills and MCP servers there.",
        "Start new work in Carbon, and finish open sessions where they began. Carbon doesn’t document a way to import them.",
        "Use separate worktrees if both apps work on one repository, so the agents don’t edit the same files.",
      ],
    },
    faq: [
      {
        question: "Do I need a second Claude subscription?",
        answer:
          "No. Carbon uses the login your Claude Code CLI already has. Work in either app counts against the same plan.",
      },
      {
        question: "Is Carbon made by Anthropic?",
        answer: "No. Carbon is a separate app that runs the Claude Code CLI you install.",
      },
      {
        question: "Can Claude Code and Codex work on the same project in Carbon?",
        answer:
          "Yes, in separate sessions. Give each a worktree and they get their own branch and files. One session runs one agent from start to finish.",
      },
    ],
    sources: {
      desktop: { label: "Claude Code: desktop", url: "https://code.claude.com/docs/en/desktop" },
      linux: { label: "Claude desktop on Linux", url: "https://code.claude.com/docs/en/desktop-linux" },
      mobile: { label: "Claude Code: mobile", url: "https://code.claude.com/docs/en/mobile" },
      schedule: { label: "Claude Code: scheduled tasks", url: "https://code.claude.com/docs/en/desktop-scheduled-tasks" },
      simulator: { label: "Claude Code: iOS Simulator", url: "https://code.claude.com/docs/en/desktop-ios-simulator" },
      availability: { label: "Claude Code: feature availability", url: "https://code.claude.com/docs/en/feature-availability" },
      pricing: { label: "Claude pricing", url: "https://claude.com/pricing" },
    },
  },
  {
    slug: "codex-app",
    name: "Codex app",
    short: "the Codex app",
    column: "Codex in ChatGPT desktop",
    title: "Carbon vs the Codex app",
    description:
      "The Codex app is now part of ChatGPT desktop. Compare it with Carbon, which runs the same Codex on your ChatGPT plan beside Claude Code and other agents.",
    heading: "Carbon or the Codex app?",
    intro:
      "OpenAI’s Codex app is now part of the ChatGPT desktop app. Carbon runs Codex too, through the Codex CLI on your machine and the same ChatGPT plan. The choice is between one app for everything OpenAI, and one app for several agents.",
    hub: "For Codex users who want to keep their ChatGPT plan and add other agents.",
    checked: "2027-01-02",
    pickThem: "You work in ChatGPT all day, or you hand tasks to Codex in the cloud.",
    pickCarbon: "You want to keep Codex and your ChatGPT plan, and run Claude Code or other agents next to it.",
    rows: [
      { key: "agents", them: "Codex", source: "app" },
      { key: "accounts", them: "Your ChatGPT plan, from Free with limits", source: "pricing" },
      {
        key: "platforms",
        them: "macOS and Windows. Linux is in preview for Ubuntu, Debian, Fedora and Arch.",
        source: "linux",
      },
      {
        key: "isolation",
        them: "Optional Git worktree, with a handoff between it and your local checkout",
        source: "worktrees",
      },
      { key: "review", them: "Review pane with feedback on lines, staging and reverting", source: "review" },
      { key: "prs", them: "Reviews GitHub pull requests. GitLab merge requests are in preview.", source: "review" },
      { key: "cloud", them: "Cloud tasks on OpenAI’s machines", source: "modes" },
      { key: "remote", them: "Your own dev box over SSH", source: "devbox" },
      { key: "phone", them: "ChatGPT mobile app, which can control a connected computer", source: "remote" },
      {
        key: "schedule",
        them: "Scheduled tasks. Those on local projects need the computer on and the app running.",
        source: "schedule",
      },
      { key: "browser", them: "Built-in browser", source: "browser" },
      {
        key: "licence",
        them: "The Codex CLI, SDK and app server are open source. The desktop app is not on OpenAI’s list.",
        source: "openSource",
      },
    ],
    differences: [
      {
        title: "The same Codex in a different window",
        body: "Carbon asks the Codex CLI which models your account can use and shows those. The sandbox is Codex’s own as well. What changes is the app around it. In Carbon the next session can be Claude Code, pi or Grok Build.",
      },
      {
        title: "Moving between worktree and checkout",
        body: "The Codex app can hand a chat and its code from a worktree back to your local checkout. Carbon fixes that choice when a session starts. Each Carbon worktree gets a named branch straight away, while Codex starts in a detached HEAD and lets you create a branch later.",
      },
      {
        title: "What you give up while Codex works",
        body: "In Carbon, you can’t change the model, effort or permission mode while a Codex turn is running. Between turns you can change all three. Carbon offers Ask, Auto and Full access for Codex, and no separate Plan mode.",
      },
      {
        title: "Closing the app",
        body: "On a Mac, a Carbon session keeps running after you quit the app. With Codex, tasks sent to the cloud don’t depend on your computer at all, which goes further if you’re happy to work there.",
      },
    ],
    chooseThem: [
      "You want cloud tasks that run without your computer.",
      "You want chat, files and coding in one OpenAI app.",
      "You move work between a worktree and your checkout often.",
      "You comment on lines or stage files while reviewing, or you use GitLab. Carbon’s diffs are read-only and its pull request panel is for GitHub.",
      "You need a stable Windows app. Carbon for Windows is in beta.",
    ],
    moving: {
      title: "Running Codex inside Carbon",
      steps: [
        "Install the Codex CLI and run codex login. Sign in with ChatGPT, or use an OpenAI API key.",
        "Attach your project in Carbon and pick Codex for the session.",
        "Turn on New worktree if you also have the Codex app open on that repository.",
        "For a second opinion, start a Claude Code session on the same project.",
      ],
    },
    faq: [
      {
        question: "Does Carbon use my ChatGPT plan?",
        answer:
          "Yes. It runs the Codex CLI with the login you already have, so usage counts against your plan. An OpenAI API key works too.",
      },
      {
        question: "Where did the Codex app go?",
        answer: "OpenAI’s docs now cover Codex as part of the ChatGPT desktop app.",
      },
      {
        question: "Can Carbon start Codex cloud tasks?",
        answer: "Carbon runs Codex on your machine or on a server you connect. For cloud tasks, use Codex itself.",
      },
    ],
    sources: {
      app: { label: "ChatGPT desktop app", url: "https://learn.chatgpt.com/docs/app" },
      linux: { label: "ChatGPT desktop for Linux", url: "https://learn.chatgpt.com/docs/linux/linux-app" },
      worktrees: { label: "Codex: Git worktrees", url: "https://learn.chatgpt.com/docs/environments/git-worktrees" },
      modes: { label: "Codex: local, worktree and cloud", url: "https://learn.chatgpt.com/docs/environments/modes" },
      review: { label: "Codex: code review", url: "https://learn.chatgpt.com/docs/code-review" },
      devbox: { label: "Codex: dev box", url: "https://learn.chatgpt.com/docs/environments/dev-box" },
      remote: { label: "Codex: remote", url: "https://learn.chatgpt.com/docs/remote" },
      schedule: { label: "Codex: scheduled tasks", url: "https://learn.chatgpt.com/docs/automations" },
      browser: { label: "Codex: browser", url: "https://learn.chatgpt.com/docs/browser" },
      openSource: { label: "Codex: open source", url: "https://learn.chatgpt.com/docs/open-source" },
      pricing: { label: "Codex pricing", url: "https://learn.chatgpt.com/docs/pricing" },
    },
  },
  {
    slug: "grok-build",
    name: "Grok Build (formerly Cursor)",
    short: "Grok Build",
    column: "Grok Build",
    title: "Carbon vs Grok Build, formerly Cursor",
    description:
      "Cursor is now Grok Build. Compare it with Carbon: a full code editor with Grok models, or a workspace for the Claude Code, Codex and Grok plans you already have.",
    heading: "Carbon or Grok Build, formerly Cursor?",
    intro:
      "Cursor was renamed Grok Build on 30 November 2026, a few months after SpaceX bought it. If you were looking for Carbon vs Cursor, this is the page. Grok Build is a code editor with agents inside. Carbon is a workspace for agents, and you keep your own editor.",
    hub: "For Cursor users, and anyone choosing between an editor and an agent workspace.",
    checked: "2027-01-02",
    pickThem: "You write a lot of code by hand and want tab completion, extensions and agents in one editor.",
    pickCarbon:
      "You mostly direct agents, and want them on the Claude, ChatGPT and Grok plans you already pay for.",
    rows: [
      { key: "editor", them: "Full code editor with tab completion and VS Code extensions", source: "agents" },
      { key: "agents", them: "Grok Build’s own agent", source: "agents" },
      {
        key: "accounts",
        them: "Grok models are included. On current plans, other models cost API list price, from Premium up.",
        source: "pricing",
      },
      { key: "platforms", them: "macOS, Windows and Linux", source: "install" },
      { key: "isolation", them: "Git worktrees for agents", source: "worktrees" },
      { key: "cloud", them: "Cloud agents, from the Premium plan", source: "pricing" },
      { key: "remote", them: "SSH hosts and self-hosted machines", source: "machines" },
      { key: "schedule", them: "Automations that run cloud agents", source: "automations" },
      {
        key: "design",
        them: "Design Mode marks up your running app for the agent. Canvases are interactive artifacts.",
        source: ["design", "canvas"],
      },
      { key: "browser", them: "Built-in browser the agent can use", source: "browser" },
      { key: "price", them: "Free, then $8, $30, $100 or $200 a month", source: "plans" },
      { key: "licence", them: NO_LICENCE, source: "agents" },
    ],
    differences: [
      {
        title: "An editor, or a place to direct agents",
        body: "Grok Build keeps the editor Cursor was known for, with a separate Agents Window. Carbon has no code editor. You read files and diffs in it, ask an agent for changes, and open files in the editor you like. You can keep Grok Build as that editor.",
      },
      {
        title: "How you pay for Claude and GPT",
        body: "On Grok Build’s current plans, Claude, GPT and Gemini models are billed on top at API list price from prepaid credit. Carbon adds no charge. It runs Claude Code and Codex on your own subscriptions, so their usual plan limits apply.",
      },
      {
        title: "Older Cursor plans still count",
        body: "Pro, Pro+, Ultra and Teams plans bought as Cursor keep working, and they still include an allowance for models from other companies. If you have one, check that allowance before you change anything. The switch to a new plan is permanent.",
      },
      {
        title: "Two meanings of design",
        body: "Grok Build’s Design Mode points at things in your running app so the agent can change them. Carbon’s Design is a canvas where you and an agent draw screens from real web layers. It is in early access.",
      },
    ],
    chooseThem: [
      "You want to type code yourself, with completion, in the same app.",
      "You rely on VS Code extensions.",
      "You want cloud agents and automations that run without your computer.",
      "Grok models are your main choice, so the plan covers most of your use.",
      "You need a stable Windows app. Carbon for Windows is in beta.",
    ],
    moving: {
      title: "Keeping the editor, adding Carbon",
      steps: [
        "Keep Grok Build installed as your editor. Nothing in Carbon replaces it.",
        "Install the agents you want in Carbon. Claude Code and Codex use your own plans, and the Grok Build CLI works with your Grok account.",
        "Attach the same repository in Carbon and start sessions in worktrees, away from the files you have open.",
        "Before you cancel a legacy Cursor plan, compare what it includes. You may not be able to return to it.",
      ],
    },
    faq: [
      {
        question: "Is Cursor the same as Grok Build?",
        answer:
          "Yes. Cursor became the Grok Build desktop app on 30 November 2026. The announcement says the editor, agent sessions and third-party models work as before.",
      },
      {
        question: "Can I run Grok in Carbon?",
        answer: "Yes. Carbon runs the Grok Build CLI, signed in with your Grok account.",
      },
      {
        question: "Can Carbon replace Cursor?",
        answer:
          "For directing agents and reviewing their work, it can. For writing code by hand, keep an editor. Carbon’s file viewer is read-only.",
      },
    ],
    sources: {
      news: { label: "Cursor is now Grok Build", url: "https://grok.com/news/cursor-is-now-grok-build" },
      agents: { label: "Grok Build: Agents Window", url: `${GROK_DOCS}/agent/agents-window` },
      pricing: { label: "Grok Build: models and pricing", url: `${GROK_DOCS}/models-and-pricing` },
      legacy: { label: "Grok Build: legacy plans", url: `${GROK_DOCS}/account/pricing/legacy-cursor-plans` },
      plans: { label: "Grok pricing", url: "https://grok.com/pricing" },
      install: { label: "Grok Build: install", url: `${GROK_DOCS}/help/getting-started/install` },
      worktrees: { label: "Grok Build: worktrees", url: `${GROK_DOCS}/configuration/worktrees` },
      machines: { label: "Grok Build: your own machines", url: `${GROK_DOCS}/cloud-agent/self-hosted/my-machines` },
      automations: { label: "Grok Build: automations", url: `${GROK_DOCS}/cloud-agent/automations` },
      design: { label: "Grok Build: Design Mode", url: `${GROK_DOCS}/agent/design-mode` },
      canvas: { label: "Grok Build: canvases", url: `${GROK_DOCS}/agent/tools/canvas` },
      browser: { label: "Grok Build: browser", url: `${GROK_DOCS}/agent/tools/browser` },
    },
  },
  {
    slug: "t3-code",
    name: "T3 Code",
    title: "Carbon vs T3 Code",
    description:
      "T3 Code and Carbon both run Claude Code, Codex and other agents on your own accounts. Compare licence, platforms, Git hosts, phones, design and remote machines.",
    heading: "Carbon or T3 Code?",
    intro:
      "These two are close. Both are free, run the agents you already use, and can give each task its own worktree. T3 Code is open source and runs in more places. Carbon adds a design canvas and documents to the same workspace.",
    hub: "For people choosing between two free workspaces that run the same agents.",
    checked: "2027-01-02",
    pickThem: "You want MIT-licensed source, stable Windows, Android or a web app, or a Git host other than GitHub.",
    pickCarbon: "You work on a Mac or Linux with GitHub, and want design, pages and slides beside your agents.",
    rows: [
      { key: "licence", them: "MIT. The T3 Code name and logo are not covered.", source: "readme" },
      { key: "platforms", them: "macOS, Windows and Linux, plus a web app", source: "install" },
      {
        key: "agents",
        them: "Codex, Claude, Grok Build, Antigravity, OpenCode, Kiro, Pi, Muse Code, fx and GitHub Copilot, plus the ACP registry",
        source: "install",
      },
      { key: "phone", them: "iOS and Android", source: "install" },
      {
        key: "prs",
        them: "GitHub, GitLab, Bitbucket, Azure DevOps, Forgejo, Gitea and others",
        source: "git",
      },
      { key: "orchestration", them: "Delegated threads, and TypeScript workflows as a Labs feature", source: "workflows" },
      { key: "schedule", them: "Scheduled tasks, and runs started by a webhook", source: "schedule" },
      { key: "simulator", them: "iOS Simulators, Android emulators and physical Android devices", source: "devices" },
      {
        key: "remote",
        them: "T3 Connect links up to 3 host machines for free. A LAN, private network or SSH also works.",
        source: "remote",
      },
      { key: "closing", them: "Keep the app open, or install its background service", source: "remote" },
      { key: "design", them: "Visual replies drawn in a thread. No design canvas documented.", source: "visuals" },
      { key: "price", them: "Free. You use your own agent accounts.", source: "site" },
    ],
    differences: [
      {
        title: "Source you can read and change",
        body: "T3 Code’s main repository is MIT-licensed. Carbon’s open-source edition is published separately under Apache-2.0. If open source decides it for you, T3 Code is the simpler answer.",
      },
      {
        title: "Where it runs",
        body: "T3 Code covers Windows, Intel Macs, Android and the browser. Carbon supports Apple silicon Macs and Linux, with Windows in beta and an iPhone app in early access. Carbon has no browser version.",
      },
      {
        title: "Design and documents",
        body: "Carbon has a canvas made of real HTML and CSS layers that you and an agent edit together, saved as files in your project. Spaces adds Markdown pages, slide decks and recordings. These are early access, so expect rough edges.",
      },
      {
        title: "Sessions after you quit",
        body: "On a Mac, Carbon installs its background server for you, and sessions live there. Quitting the app leaves them running. T3 Code can do this too, once you install its background service.",
      },
    ],
    chooseThem: [
      "Open source is a must, and you want the main repository under MIT.",
      "You use Windows every day, an Intel Mac, Android or a browser.",
      "Your code is on GitLab, Bitbucket, Azure DevOps or Forgejo.",
      "You test on Android. Carbon’s simulator is iOS only.",
      "You want to script multi-step workflows in TypeScript.",
    ],
    moving: {
      title: "Trying one beside the other",
      steps: [
        "Keep T3 Code as it is. Both apps use the agent CLIs and logins on your machine.",
        "Attach one repository in Carbon and turn on New worktree for each session.",
        "Don’t point both apps at the same worktree. Two agents there can overwrite each other’s files.",
        "Compare on one real task, from prompt to merged pull request.",
        "Going the other way is easier on history: T3 Code can import Claude Code, Codex and Pi sessions from the last 30 days. Carbon doesn’t document an import.",
      ],
    },
    faq: [
      {
        question: "Are both free?",
        answer:
          "Yes. Both are free to download, and you pay your agent providers. T3 Connect is free for 3 host machines, and a paid T3 Chat plan raises that limit.",
      },
      {
        question: "Is Carbon open source like T3 Code?",
        answer:
          "Not in the same way. An open-source edition of Carbon is published separately under Apache-2.0. T3 Code’s main repository is MIT.",
      },
      {
        question: "Do they support the same agents?",
        answer:
          "They overlap on Claude Code, Codex, Grok Build, pi and fx. T3 Code lists more built-in providers. Carbon builds in Mistral Vibe, and both can add agents through the Agent Client Protocol.",
      },
    ],
    sources: {
      site: { label: "T3 Code", url: "https://t3.codes" },
      readme: { label: "T3 Code repository", url: "https://github.com/pingdotgg/t3code" },
      install: { label: "T3 Code: install", url: `${T3_DOCS}/install.md` },
      faq: { label: "T3 Code: FAQ", url: `${T3_DOCS}/faq.md` },
      git: { label: "T3 Code: source control", url: `${T3_DOCS}/source-control.md` },
      workflows: { label: "T3 Code: workflows", url: `${T3_DOCS}/workflows.md` },
      schedule: { label: "T3 Code: scheduled tasks", url: `${T3_DOCS}/project-settings.md` },
      devices: { label: "T3 Code: devices", url: `${T3_DOCS}/devices.md` },
      remote: { label: "T3 Code: remote access", url: `${T3_DOCS}/remote-access.md` },
      visuals: { label: "T3 Code: visual replies", url: `${T3_DOCS}/html-renders.md` },
    },
  },
  {
    slug: "orca",
    name: "Orca",
    title: "Carbon vs Orca",
    description:
      "Orca runs almost any CLI agent on macOS, Windows and Linux under an MIT licence. Compare it with Carbon on agents, chat, bots, review, design and remote machines.",
    heading: "Carbon or Orca?",
    intro:
      "Orca covers more ground: more agents, more platforms, more trackers, and the choice of a chat or the raw terminal. Carbon covers less and gives each agent one chat view, with a design canvas and documents beside it.",
    hub: "For people weighing the widest choice of agents against a more focused workspace.",
    checked: "2027-01-02",
    pickThem: "You want any CLI agent in its own terminal, a stable Windows app, or bots your team can reach from Slack.",
    pickCarbon: "You want a few main agents in one consistent chat, with design, pages and slides in the same app.",
    rows: [
      { key: "agents", them: "Any CLI agent, in a terminal. Supported agents also get a chat view.", source: "chat" },
      { key: "platforms", them: "macOS, Windows and Linux", source: "install" },
      { key: "review", them: "Notes on diff lines, sent back to the agent", source: "readme" },
      { key: "prs", them: "Pull requests, with failing checks and review comments sent to an agent", source: "readme" },
      { key: "issues", them: "GitHub, GitLab, Linear and Jira", source: "mobile" },
      {
        key: "assistants",
        them: "Bots with memory and schedules, reachable from Slack, Linear and GitHub",
        source: "bots",
      },
      {
        key: "remote",
        them: "SSH hosts, your own Orca server, or a cloud VM per workspace on your account",
        source: "ways",
      },
      { key: "phone", them: "iOS and Android, in beta", source: "mobile" },
      {
        key: "design",
        them: "Design Mode picks elements from a page in the browser. No design canvas documented.",
        source: "design",
      },
      { key: "simulator", them: "iOS Simulator and Android emulator", source: "readme" },
      { key: "price", them: "Free. Enterprise is by contact.", source: "enterprise" },
      { key: "licence", them: "MIT", source: "readme" },
    ],
    differences: [
      {
        title: "Terminal or chat",
        body: "Orca can show an agent’s own terminal interface, and that is how it runs nearly any CLI. Carbon draws every agent in the same chat: tool calls, approvals, questions and diffs look alike whichever agent is behind them. If you love your agent’s terminal interface, Orca keeps it.",
      },
      {
        title: "Bots and Atoms",
        body: "Both apps have assistants with a memory and a schedule. Orca’s bots are on by default, come with templates, and take jobs from Slack, Linear and GitHub. Carbon’s Atoms are in early access and live in the app, where they hand work to project sessions.",
      },
      {
        title: "Design",
        body: "Orca’s Design Mode copies an element from a running page into your prompt. Carbon can send page elements to an agent as well, in early access. Carbon also has a canvas for drawing screens before they exist, with layers that export as HTML.",
      },
      {
        title: "Review",
        body: "Orca lets you write notes on lines of a diff and send them to the agent. In Carbon you read the diff and describe the change in chat.",
      },
    ],
    chooseThem: [
      "You use agents Carbon doesn’t build in, or you switch between many.",
      "You want to work in the agent’s own terminal interface.",
      "Your issues are in Jira or GitLab.",
      "You want teammates to hand work to a bot from Slack.",
      "You need stable Windows, an Intel Mac, or Android.",
      "Open source is a must, and you want the main repository under MIT.",
    ],
    moving: {
      title: "Trying Carbon next to Orca",
      steps: [
        "Leave Orca’s worktrees where they are. Carbon makes its own inside each project.",
        "Check that your main agents are built into Carbon. Others may work through the Agent Client Protocol, which not every CLI speaks.",
        "Attach one project and run the same kind of task you would give Orca.",
        "Keep Orca for Slack bots, Jira and Android work. Carbon doesn’t cover those.",
      ],
    },
    faq: [
      {
        question: "Does Carbon run every agent Orca does?",
        answer:
          "No. Carbon builds in Claude Code, Codex, pi, fx, Grok Build and Mistral Vibe, and can add agents that speak the Agent Client Protocol. Orca can run any CLI agent in a terminal.",
      },
      {
        question: "Which one is open source?",
        answer:
          "Orca is MIT-licensed. An open-source edition of Carbon is published separately under Apache-2.0.",
      },
      {
        question: "Can both use my existing subscriptions?",
        answer: "Yes. Both run the agents installed on your machine, with your own accounts.",
      },
    ],
    sources: {
      readme: { label: "Orca repository", url: "https://github.com/stablyai/orca" },
      install: { label: "Orca: install", url: "https://orca.dev/docs/install" },
      chat: { label: "Orca: native chat", url: "https://orca.dev/docs/agents/native-chat" },
      bots: { label: "Orca: bots", url: "https://orca.dev/docs/bots" },
      ways: { label: "Orca: ways to run", url: "https://orca.dev/docs/ways-to-run" },
      mobile: { label: "Orca: mobile", url: "https://orca.dev/docs/mobile" },
      design: { label: "Orca: Design Mode", url: "https://orca.dev/docs/browser/design-mode" },
      enterprise: { label: "Orca: enterprise", url: "https://orca.dev/enterprise" },
    },
  },
  {
    slug: "emdash",
    name: "Emdash",
    column: "Emdash Classic",
    title: "Carbon vs Emdash Classic and 2.0",
    description:
      "Emdash is now two products: the open-source Classic app and 2.0, for teams in the cloud. See how each compares with Carbon and which one fits you.",
    heading: "Carbon or Emdash?",
    intro:
      "Emdash is now two products. Emdash Classic is the open-source desktop app. Emdash 2.0 is for teams, runs agents in the cloud or on your own infrastructure, and is in early access. New development has moved to 2.0, while Classic still gets fixes. The table compares Carbon with Classic, because that is the one you can download.",
    hub: "For Emdash users deciding between Classic, 2.0 and something else.",
    checked: "2027-01-02",
    pickThem:
      "You want an Apache-licensed app with a long list of agents and trackers, or cloud agents for a whole team.",
    pickCarbon: "You want a desktop app that still gets new features, with design and documents beside your agents.",
    rows: [
      {
        key: "status",
        them: "Classic stays available and gets fixes. New development has moved to Emdash 2.0.",
        source: "download",
      },
      { key: "licence", them: "Apache-2.0", source: "readme" },
      { key: "platforms", them: "macOS, Windows and Linux", source: "classic" },
      { key: "agents", them: "35 agent CLIs, including Claude Code, Codex, Grok and GitHub Copilot", source: "providers" },
      { key: "isolation", them: "Git worktree for each task, or an existing workspace", source: "remote" },
      { key: "review", them: "Stage, discard, edit and commit from the diff view", source: "diff" },
      { key: "prs", them: "GitHub pull requests with files, checks, comments and merge state", source: "diff" },
      { key: "issues", them: "Linear, Jira, GitHub, Notion, Asana and more", source: "classic" },
      { key: "remote", them: "Projects on your own machines over SSH", source: "remote" },
      { key: "closing", them: "Optional tmux sessions keep agents alive across reconnects", source: "overview" },
      { key: "schedule", them: "Automations on a cron schedule", source: "automations" },
      { key: "phone", them: "Not documented for Classic", source: "overview" },
      { key: "design", them: "Not documented", source: "overview" },
      { key: "price", them: "Free download. You use your own agent accounts.", source: "classic" },
    ],
    differences: [
      {
        title: "Classic or 2.0 is the first question",
        body: "If you run Classic today, nothing forces you to move. Emdash says it stays available and keeps getting fixes. If you want what Emdash builds next, that is 2.0, built for teams working in the cloud. Carbon is closer to Classic: an app on your machine, using your agents.",
      },
      {
        title: "Changing files during review",
        body: "Classic does more with a diff. You can stage, discard and edit changes, then commit and open a pull request by hand. Carbon’s diffs are read-only. You ask the agent to commit, or press a button that sends that request.",
      },
      {
        title: "Breadth of agents and trackers",
        body: "Classic detects 35 agent CLIs and pulls issues from more trackers. Carbon builds in six agents and connects to Linear and GitHub. It shows each of them in the same chat, with approvals and questions as cards.",
      },
      {
        title: "Design and documents",
        body: "Carbon has a design canvas, Markdown pages and slide decks that agents can edit. They are in early access. Emdash Classic’s docs don’t describe an equivalent.",
      },
    ],
    chooseThem: [
      "Open source is a must, and you want the main repository under Apache-2.0.",
      "You use agents beyond Carbon’s six, such as GitHub Copilot, Amp or Cline.",
      "Your issues are in Jira, Notion or Asana.",
      "You need stable Windows or an Intel Mac.",
      "Your team wants shared cloud agents, and you can wait for 2.0 access.",
    ],
    moving: {
      title: "Moving from Emdash Classic",
      steps: [
        "Commit or push the work in your Emdash worktrees. Branches are ordinary Git, so nothing else has to move.",
        "Check your agents. Claude Code, Codex, Grok Build, pi, fx and Mistral Vibe are built into Carbon.",
        "Connect Linear or GitHub in Carbon if you start tasks from issues.",
        "Attach the repository and run new tasks in Carbon. Carbon doesn’t document a way to import Emdash conversations.",
        "Keep Classic installed until your open tasks are merged.",
      ],
    },
    faq: [
      {
        question: "Is Emdash still open source?",
        answer: "Emdash Classic is, under Apache-2.0. Its site describes 2.0 as a cloud product in early access.",
      },
      {
        question: "Should I wait for Emdash 2.0?",
        answer:
          "If you want cloud agents your whole team shares, join its waitlist. If you want agents on your own machine today, Classic and Carbon both do that now.",
      },
      {
        question: "Does Carbon work with a remote machine like Emdash?",
        answer: "Yes. Carbon can install its server on a Linux machine over SSH and run sessions there.",
      },
    ],
    sources: {
      two: { label: "Emdash 2.0", url: "https://emdash.com" },
      classic: { label: "Emdash Classic", url: "https://emdash.com/classic" },
      download: { label: "Emdash: download", url: "https://emdash.com/download" },
      overview: { label: "Emdash Classic docs", url: "https://emdash.com/classic/docs" },
      providers: { label: "Emdash Classic: providers", url: "https://emdash.com/classic/docs/providers" },
      diff: { label: "Emdash Classic: diff view", url: "https://emdash.com/classic/docs/diff-view" },
      automations: { label: "Emdash Classic: automations", url: "https://emdash.com/classic/docs/automations" },
      remote: {
        label: "Emdash Classic: remote projects",
        url: "https://emdash.com/classic/docs/remote-development/remote-projects",
      },
      readme: { label: "Emdash repository", url: "https://github.com/generalaction/emdash" },
    },
  },
];

/// "2027-01-02" as readers see it.
export function formatChecked(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function carbonFact(key: RowKey) {
  return CARBON[key];
}
