import type { McpApp, McpServerEntry, McpSource } from "@/types/events";

/// How a reader connects a service: approve Carbon in the browser, do that
/// through an app they made at the provider first, paste a key, name the
/// environment variable a token sits in, or nothing at all because the server
/// is public.
export type Connect =
  | { how: "browser" }
  | AppConnect
  | { how: "key"; keysUrl: string; prefix: string }
  | { how: "variable"; suggested: string }
  | { how: "open" };

/// `id` and `secret` are the provider's own words for the two fields; no
/// `secret` means it issues none to an app on the reader's machine.
export type AppConnect = {
  how: "app"; appsUrl: string; appsLabel: string; id: string; secret?: string;
  /// The part of the address every org shares, where the rest is the reader's to change.
  base?: string;
};

export type Service = {
  /// Also the server's name in Carbon's MCP config, so it is what `$` offers.
  id: string;
  label: string;
  description: string;
  category: Category;
  url: string;
  connect: Connect;
  /// Something the reader has to know before connecting.
  note?: string;
};

export const CATEGORIES = [
  "Development", "Monitoring & analytics", "Planning & docs", "Meetings", "Design & websites",
  "Search & knowledge", "Sales", "Marketing", "Communication & support", "Finance", "Automation",
] as const;
export type Category = (typeof CATEGORIES)[number];

const browser: Connect = { how: "browser" };
/// Where a provider sends the browser back. Readers paste it into the app they
/// make, so changing the port breaks every app already made.
const CALLBACK_PORT = 47821;
export const CALLBACK_URL = `http://localhost:${CALLBACK_PORT}/callback`;

const open: Connect = { how: "open" };

/// Services agents reach over MCP. Addresses and sign-in methods come from
/// integrations.sh and the providers' docs, and were each checked against the
/// live server. One that takes neither a new client nor the reader's own app is out.
export const SERVICES: Service[] = [
  { id: "apify", label: "Apify", category: "Development", url: "https://mcp.apify.com", connect: browser,
    description: "Run ready-made scrapers and read their results" },
  { id: "aws", label: "AWS Docs", category: "Development", url: "https://knowledge-mcp.global.api.aws", connect: open,
    description: "AWS documentation and regional availability" },
  { id: "base44", label: "Base44", category: "Development", url: "https://app.base44.com/mcp", connect: browser,
    description: "Create and edit your Base44 apps" },
  { id: "buildkite", label: "Buildkite", category: "Development", url: "https://mcp.buildkite.com/mcp", connect: browser,
    description: "Pipelines, builds, and job logs" },
  { id: "cloudflare", label: "Cloudflare", category: "Development", url: "https://mcp.cloudflare.com/mcp", connect: browser,
    description: "Workers, storage, DNS, and the rest of your account" },
  { id: "gitlab", label: "GitLab", category: "Development", url: "https://gitlab.com/api/v4/mcp", connect: browser,
    description: "Projects, merge requests, issues, and pipelines on GitLab.com" },
  { id: "jam", label: "Jam", category: "Development", url: "https://mcp.jam.dev/mcp", connect: browser,
    description: "Bug reports with their logs, requests, and recordings" },
  { id: "launchdarkly", label: "LaunchDarkly", category: "Development", url: "https://mcp.launchdarkly.com/mcp/fm", connect: browser,
    description: "Feature flags and their rollouts" },
  { id: "microsoftlearn", label: "Microsoft Learn", category: "Development", url: "https://learn.microsoft.com/api/mcp", connect: open,
    description: "Microsoft and Azure documentation and code samples" },
  { id: "neon", label: "Neon", category: "Development", url: "https://mcp.neon.tech/mcp", connect: browser,
    description: "Postgres projects, branches, and queries" },
  { id: "netlify", label: "Netlify", category: "Development", url: "https://netlify-mcp.netlify.app/mcp", connect: browser,
    description: "Sites, deploys, and environment variables" },
  { id: "planetscale", label: "PlanetScale", category: "Development", url: "https://mcp.pscale.dev/mcp/planetscale", connect: browser,
    description: "Databases, branches, and query insights" },
  { id: "postman", label: "Postman", category: "Development", url: "https://mcp.postman.com/mcp", connect: browser,
    description: "Collections, environments, and API specs" },
  { id: "prisma", label: "Prisma", category: "Development", url: "https://mcp.prisma.io/mcp", connect: browser,
    description: "Prisma Postgres databases and backups" },
  { id: "quicknode", label: "Quicknode", category: "Development", url: "https://mcp.quicknode.com/mcp", connect: browser,
    description: "Blockchain endpoints and their usage" },
  { id: "railway", label: "Railway", category: "Development", url: "https://mcp.railway.com", connect: browser,
    description: "Projects, services, and deployments" },
  { id: "render", label: "Render", category: "Development", url: "https://mcp.render.com/mcp",
    connect: { how: "key", keysUrl: "https://dashboard.render.com/u/settings?add-api-key", prefix: "Bearer " },
    description: "Services, databases, and logs" },
  { id: "supabase", label: "Supabase", category: "Development", url: "https://mcp.supabase.com/mcp", connect: browser,
    description: "Database, auth, storage, and edge functions" },
  { id: "vercel", label: "Vercel", category: "Development", url: "https://mcp.vercel.com", connect: browser,
    description: "Projects, deployments, and logs" },

  { id: "amplitude", label: "Amplitude", category: "Monitoring & analytics", url: "https://mcp.amplitude.com/mcp", connect: browser,
    description: "Charts, dashboards, and experiments" },
  { id: "axiom", label: "Axiom", category: "Monitoring & analytics", url: "https://mcp.axiom.co/mcp", connect: browser,
    description: "Logs, traces, and queries over your datasets" },
  { id: "contentsquare", label: "Contentsquare", category: "Monitoring & analytics", url: "https://api.contentsquare.com/mcp", connect: browser,
    description: "Page performance and visitor behavior" },
  { id: "datadog", label: "Datadog", category: "Monitoring & analytics", url: "https://mcp.datadoghq.com/v1/mcp", connect: browser,
    description: "Logs, metrics, traces, and incidents",
    note: "This is Datadog's US1 site. For another site, add a server named datadog with its address under MCP." },
  { id: "grafana", label: "Grafana Cloud", category: "Monitoring & analytics", url: "https://mcp.grafana.com/mcp", connect: browser,
    description: "Dashboards, metrics, logs, and alerts" },
  { id: "hex", label: "Hex", category: "Monitoring & analytics", url: "https://app.hex.tech/mcp", connect: browser,
    description: "Data projects and answers from your warehouse" },
  { id: "honeycomb", label: "Honeycomb", category: "Monitoring & analytics", url: "https://mcp.honeycomb.io/mcp", connect: browser,
    description: "Traces, queries, and boards",
    note: "This is Honeycomb's US site. For the EU one, add a server named honeycomb with its address under MCP." },
  { id: "incident", label: "incident.io", category: "Monitoring & analytics", url: "https://mcp.incident.io/mcp", connect: browser,
    description: "Incidents, follow-ups, and on-call" },
  { id: "mixpanel", label: "Mixpanel", category: "Monitoring & analytics", url: "https://mcp.mixpanel.com/mcp", connect: browser,
    description: "Events, funnels, and retention" },
  { id: "motherduck", label: "MotherDuck", category: "Monitoring & analytics", url: "https://api.motherduck.com/mcp", connect: browser,
    description: "DuckDB databases and SQL queries" },
  { id: "newrelic", label: "New Relic", category: "Monitoring & analytics", url: "https://mcp.newrelic.com/mcp/", connect: browser,
    description: "Metrics, logs, alerts, and incidents",
    note: "This is New Relic's US site. For the EU one, add a server named newrelic with its address under MCP." },
  { id: "pagerduty", label: "PagerDuty", category: "Monitoring & analytics", url: "https://mcp.pagerduty.com/mcp",
    connect: { how: "key", keysUrl: "https://support.pagerduty.com/docs/using-the-api#section-generating-a-general-access-rest-api-key", prefix: "Token token=" },
    description: "Incidents, services, and schedules" },
  { id: "pendo", label: "Pendo", category: "Monitoring & analytics", url: "https://app.pendo.io/mcp/v0/shttp", connect: browser,
    description: "Product usage, visitors, and accounts",
    note: "This is Pendo's US site. For the EU one, add a server named pendo with its address under MCP." },
  { id: "posthog", label: "PostHog", category: "Monitoring & analytics", url: "https://mcp.posthog.com/mcp", connect: browser,
    description: "Product analytics, feature flags, and errors" },
  { id: "sentry", label: "Sentry", category: "Monitoring & analytics", url: "https://mcp.sentry.dev/mcp", connect: browser,
    description: "Errors, traces, and releases" },
  { id: "supermetrics", label: "Supermetrics", category: "Monitoring & analytics", url: "https://mcp.supermetrics.com/mcp", connect: browser,
    description: "Ad and marketing data from your connected sources" },
  { id: "thoughtspot", label: "ThoughtSpot", category: "Monitoring & analytics", url: "https://agent.thoughtspot.app/mcp", connect: browser,
    description: "Questions answered from your business data" },

  { id: "airtable", label: "Airtable", category: "Planning & docs", url: "https://mcp.airtable.com/mcp", connect: browser,
    description: "Bases, tables, and records" },
  { id: "atlassian", label: "Atlassian", category: "Planning & docs", url: "https://mcp.atlassian.com/v1/mcp", connect: browser,
    description: "Jira issues and Confluence pages" },
  { id: "clickup", label: "ClickUp", category: "Planning & docs", url: "https://mcp.clickup.com/mcp", connect: browser,
    description: "Tasks, lists, and docs" },
  { id: "craft", label: "Craft", category: "Planning & docs", url: "https://mcp.craft.do/my/mcp", connect: browser,
    description: "Documents, tasks, and daily notes" },
  { id: "dropbox", label: "Dropbox", category: "Planning & docs", url: "https://mcp.dropbox.com/mcp", connect: browser,
    description: "Find and read your files" },
  { id: "egnyte", label: "Egnyte", category: "Planning & docs", url: "https://mcp-server.egnyte.com/mcp", connect: browser,
    description: "Find and read your company's files" },
  { id: "guru", label: "Guru", category: "Planning & docs", url: "https://mcp.api.getguru.com/mcp", connect: browser,
    description: "Answers and cards from your company wiki" },
  { id: "jotform", label: "Jotform", category: "Planning & docs", url: "https://mcp.jotform.com/mcp-app", connect: browser,
    description: "Forms and their submissions" },
  { id: "mem", label: "Mem", category: "Planning & docs", url: "https://mcp.mem.ai/mcp", connect: browser,
    description: "Notes and collections" },
  { id: "monday", label: "monday.com", category: "Planning & docs", url: "https://mcp.monday.com/mcp", connect: browser,
    description: "Boards, items, and updates" },
  { id: "notion", label: "Notion", category: "Planning & docs", url: "https://mcp.notion.com/mcp", connect: browser,
    description: "Pages, databases, and comments" },
  { id: "processstreet", label: "Process Street", category: "Planning & docs", url: "https://mcp.process.st", connect: browser,
    description: "Workflows, runs, and tasks" },
  { id: "todoist", label: "Todoist", category: "Planning & docs", url: "https://ai.todoist.net/mcp", connect: browser,
    description: "Tasks and projects" },

  { id: "circleback", label: "Circleback", category: "Meetings", url: "https://app.circleback.ai/api/mcp", connect: browser,
    description: "Meeting notes, transcripts, and action items" },
  { id: "fathom", label: "Fathom", category: "Meetings", url: "https://api.fathom.ai/mcp", connect: browser,
    description: "Call recordings, summaries, and action items" },
  { id: "fellow", label: "Fellow", category: "Meetings", url: "https://fellow.app/mcp", connect: browser,
    description: "Meeting agendas, notes, and recaps" },
  { id: "fireflies", label: "Fireflies", category: "Meetings", url: "https://api.fireflies.ai/mcp", connect: browser,
    description: "Meeting transcripts and summaries" },
  { id: "grain", label: "Grain", category: "Meetings", url: "https://api.grain.com/_/mcp", connect: browser,
    description: "Recordings, transcripts, and highlights" },
  { id: "granola", label: "Granola", category: "Meetings", url: "https://mcp.granola.ai/mcp", connect: browser,
    description: "Notes from your meetings" },
  { id: "krisp", label: "Krisp", category: "Meetings", url: "https://mcp.krisp.ai/mcp", connect: browser,
    description: "Meeting transcripts, notes, and action items" },
  { id: "otter", label: "Otter", category: "Meetings", url: "https://mcp.otter.ai/mcp", connect: browser,
    description: "Meeting transcripts and summaries" },

  { id: "biorender", label: "BioRender", category: "Design & websites", url: "https://mcp.services.biorender.com/mcp", connect: browser,
    description: "Scientific icons and figure templates" },
  { id: "canva", label: "Canva", category: "Design & websites", url: "https://mcp.canva.com/mcp", connect: browser,
    description: "Find, create, and export designs" },
  { id: "cloudinary", label: "Cloudinary", category: "Design & websites", url: "https://asset-management.mcp.cloudinary.com/mcp", connect: browser,
    description: "Images, videos, and their folders" },
  { id: "excalidraw", label: "Excalidraw", category: "Design & websites", url: "https://mcp.excalidraw.com/mcp", connect: open,
    description: "Hand-drawn diagrams you open from a link" },
  { id: "figma", label: "Figma", category: "Design & websites", url: "https://mcp.figma.com/mcp", connect: browser,
    description: "Read designs, components, and variables",
    note: "Figma only accepts approved apps, so Carbon signs in through the Codex CLI, version 0.169.0 or later." },
  { id: "gamma", label: "Gamma", category: "Design & websites", url: "https://mcp.gamma.app/mcp", connect: browser,
    description: "Create presentations, documents, and pages" },
  { id: "lucid", label: "Lucid", category: "Design & websites", url: "https://mcp.lucid.app/mcp", connect: browser,
    description: "Lucidchart diagrams and Lucidspark boards" },
  { id: "magicpatterns", label: "Magic Patterns", category: "Design & websites", url: "https://mcp.magicpatterns.com/mcp", connect: browser,
    description: "Interface prototypes and their code" },
  { id: "mermaid", label: "Mermaid", category: "Design & websites", url: "https://mcp.mermaid.ai/mcp", connect: browser,
    description: "Diagrams written as text" },
  { id: "miro", label: "Miro", category: "Design & websites", url: "https://mcp.miro.com/", connect: browser,
    description: "Boards and diagrams" },
  { id: "mobbin", label: "Mobbin", category: "Design & websites", url: "https://api.mobbin.com/mcp", connect: browser,
    description: "Screens and flows from real apps" },
  { id: "paper", label: "Paper", category: "Design & websites", url: "https://mcp.paper.design", connect: browser,
    description: "Agents read and edit your Paper designs" },
  { id: "sanity", label: "Sanity", category: "Design & websites", url: "https://mcp.sanity.io", connect: browser,
    description: "Content, schemas, and releases" },
  { id: "webflow", label: "Webflow", category: "Design & websites", url: "https://mcp.webflow.com/mcp", connect: browser,
    description: "Sites, pages, and CMS collections" },
  { id: "wix", label: "Wix", category: "Design & websites", url: "https://mcp.wix.com/mcp", connect: browser,
    description: "Sites, content, and store data" },
  { id: "wordpress", label: "WordPress.com", category: "Design & websites", url: "https://public-api.wordpress.com/wpcom/v2/mcp/v1", connect: browser,
    description: "Posts, pages, and site stats" },

  { id: "consensus", label: "Consensus", category: "Search & knowledge", url: "https://mcp.consensus.app/mcp", connect: browser,
    description: "Search peer-reviewed research" },
  { id: "context7", label: "Context7", category: "Search & knowledge", url: "https://mcp.context7.com/mcp", connect: open,
    description: "Current documentation for libraries and frameworks" },
  { id: "deepwiki", label: "DeepWiki", category: "Search & knowledge", url: "https://mcp.deepwiki.com/mcp", connect: open,
    description: "Questions answered about public GitHub repositories" },
  { id: "exa", label: "Exa", category: "Search & knowledge", url: "https://mcp.exa.ai/mcp", connect: open,
    description: "Web search and page reading" },
  { id: "firecrawl", label: "Firecrawl", category: "Search & knowledge", url: "https://mcp.firecrawl.dev/mcp", connect: open,
    description: "Search the web and scrape pages" },
  { id: "huggingface", label: "Hugging Face", category: "Search & knowledge", url: "https://huggingface.co/mcp", connect: open,
    description: "Public models, datasets, and Spaces" },
  { id: "scite", label: "Scite", category: "Search & knowledge", url: "https://api.scite.ai/mcp", connect: browser,
    description: "Papers and how others cite them" },
  { id: "tavily", label: "Tavily", category: "Search & knowledge", url: "https://mcp.tavily.com/mcp", connect: browser,
    description: "Web search, page extraction, and crawling" },

  { id: "apollo", label: "Apollo.io", category: "Sales", url: "https://mcp.apollo.io/mcp", connect: browser,
    description: "Find leads and enrich contacts" },
  { id: "attio", label: "Attio", category: "Sales", url: "https://mcp.attio.com/mcp", connect: browser,
    description: "People, companies, deals, and notes" },
  { id: "clarify", label: "Clarify", category: "Sales", url: "https://api.clarify.ai/mcp", connect: browser,
    description: "People, companies, and deals" },
  { id: "clay", label: "Clay", category: "Sales", url: "https://api.clay.com/v3/mcp", connect: browser,
    description: "Research and enrich people and companies" },
  { id: "close", label: "Close", category: "Sales", url: "https://mcp.close.com/mcp", connect: browser,
    description: "Leads, opportunities, and calls" },
  { id: "cognism", label: "Cognism", category: "Sales", url: "https://mcp.cognism.com/mcp", connect: browser,
    description: "Business contact and company data" },
  { id: "commonroom", label: "Common Room", category: "Sales", url: "https://mcp.commonroom.io/mcp", connect: browser,
    description: "Buyer signals, contacts, and accounts" },
  { id: "dayai", label: "Day AI", category: "Sales", url: "https://day.ai/api/mcp", connect: browser,
    description: "Customer relationships built from your meetings and email" },
  { id: "folk", label: "folk", category: "Sales", url: "https://mcp.folk.app/mcp", connect: browser,
    description: "People, companies, and deals" },
  { id: "highlevel", label: "HighLevel", category: "Sales", url: "https://services.leadconnectorhq.com/mcp/", connect: browser,
    description: "Contacts, conversations, and pipelines" },
  { id: "hubspot", label: "HubSpot", category: "Sales", url: "https://mcp.hubspot.com",
    connect: { how: "app", appsUrl: "https://app.hubspot.com/l/mcp-auth-apps/", appsLabel: "Create a connector", id: "Client ID", secret: "Client secret" },
    description: "Contacts, companies, deals, and marketing content",
    note: "In HubSpot, create an MCP connector with the callback address above, then paste its client ID and secret here." },
  { id: "hunter", label: "Hunter", category: "Sales", url: "https://mcp.hunter.io/mcp", connect: browser,
    description: "Find and verify work email addresses" },
  { id: "instantly", label: "Instantly", category: "Sales", url: "https://mcp.instantly.ai/mcp", connect: browser,
    description: "Cold email campaigns, leads, and replies" },
  { id: "lemlist", label: "lemlist", category: "Sales", url: "https://app.lemlist.com/mcp", connect: browser,
    description: "Outreach campaigns and leads" },
  { id: "lightfield", label: "Lightfield", category: "Sales", url: "https://mcp.lightfield.app/mcp", connect: browser,
    description: "Accounts, contacts, and opportunities" },
  { id: "lusha", label: "Lusha", category: "Sales", url: "https://mcp.lusha.com/", connect: browser,
    description: "Find and enrich business contacts" },
  { id: "mixmax", label: "Mixmax", category: "Sales", url: "https://mcp.mixmax.com/mcp", connect: browser,
    description: "Email sequences, meetings, and tracking" },
  { id: "outreach", label: "Outreach", category: "Sales", url: "https://api.outreach.io/mcp/", connect: browser,
    description: "Prospects, sequences, and sales activity" },
  { id: "pandadoc", label: "PandaDoc", category: "Sales", url: "https://mcp.pandadoc.com/v1/mcp", connect: browser,
    description: "Proposals, quotes, and contracts" },
  { id: "salesforce", label: "Salesforce", category: "Sales", url: "https://api.salesforce.com/platform/mcp/v1/platform/sobject-all",
    connect: { how: "app", appsUrl: "https://help.salesforce.com/s/articleView?id=platform.headless_toolkit_app_register_third_party_agents.htm&type=5",
      appsLabel: "Registration guide", id: "Consumer key", base: "https://api.salesforce.com/platform/mcp/v1/" },
    description: "Accounts, contacts, opportunities, and any other record",
    note: "A Salesforce admin turns on the sobject-all server and registers Carbon in the Headless Toolkit App, to run on each user's local machine. Production orgs need usage-based billing, so Salesforce may charge for use. A sandbox works without it: change the address to .../v1/sandbox/platform/sobject-all." },
  { id: "smartlead", label: "Smartlead", category: "Sales", url: "https://mcp.smartlead.ai/mcp", connect: browser,
    description: "Cold email campaigns and mailboxes" },
  { id: "streak", label: "Streak", category: "Sales", url: "https://api.streak.com/mcp", connect: browser,
    description: "Pipelines and contacts from your Gmail CRM" },

  { id: "airops", label: "AirOps", category: "Marketing", url: "https://app.airops.com/mcp", connect: browser,
    description: "Content workflows and AI search visibility" },
  { id: "bitly", label: "Bitly", category: "Marketing", url: "https://api-ssl.bitly.com/v4/mcp", connect: browser,
    description: "Short links, QR codes, and clicks" },
  { id: "braze", label: "Braze", category: "Marketing", url: "https://mcp.braze.com/mcp", connect: browser,
    description: "Campaigns, Canvases, and segments",
    note: "A Braze admin has to approve Carbon before you can sign in. For Braze's EU site, add a server named braze with its address under MCP." },
  { id: "brevo", label: "Brevo", category: "Marketing", url: "https://mcp.brevo.com/v1/brevo/mcp", connect: browser,
    description: "Email and SMS campaigns and contacts" },
  { id: "buffer", label: "Buffer", category: "Marketing", url: "https://mcp.buffer.com/mcp", connect: browser,
    description: "Social posts, channels, and schedules" },
  { id: "coupler", label: "Coupler.io", category: "Marketing", url: "https://mcp.coupler.io/mcp", connect: browser,
    description: "Data flows from your marketing and sales apps" },
  { id: "customerio", label: "Customer.io", category: "Marketing", url: "https://mcp.customer.io/mcp", connect: browser,
    description: "Campaigns, segments, and customer profiles" },
  { id: "dataforseo", label: "DataForSEO", category: "Marketing", url: "https://mcp.dataforseo.com/mcp", connect: browser,
    description: "Search results, keywords, and backlinks data" },
  { id: "dub", label: "Dub", category: "Marketing", url: "https://mcp.dub.sh/mcp/dub-links", connect: browser,
    description: "Short links and their analytics" },
  { id: "hootsuite", label: "Hootsuite", category: "Marketing", url: "https://mcp.hootsuite.com/mcp", connect: browser,
    description: "Social posts and their performance" },
  { id: "kit", label: "Kit", category: "Marketing", url: "https://app.kit.com/mcp", connect: browser,
    description: "Subscribers, broadcasts, and sequences" },
  { id: "klaviyo", label: "Klaviyo", category: "Marketing", url: "https://mcp.klaviyo.com/mcp", connect: browser,
    description: "Campaigns, flows, and customer profiles" },
  { id: "mailchimp", label: "Mailchimp", category: "Marketing", url: "https://mcp.mailchimp.com/mcp", connect: browser,
    description: "Audiences, campaigns, and reports" },
  { id: "mailerlite", label: "MailerLite", category: "Marketing", url: "https://mcp.mailerlite.com/mcp", connect: browser,
    description: "Subscribers, campaigns, and automations" },
  { id: "metricool", label: "Metricool", category: "Marketing", url: "https://ai.metricool.com/mcp", connect: browser,
    description: "Social and ad analytics, and post scheduling" },
  { id: "peec", label: "Peec AI", category: "Marketing", url: "https://api.peec.ai/mcp", connect: browser,
    description: "How AI search mentions your brand" },
  { id: "semrush", label: "Semrush", category: "Marketing", url: "https://mcp.semrush.com/v1/mcp", connect: browser,
    description: "Keywords, rankings, and competitor traffic" },
  { id: "substack", label: "Substack", category: "Marketing", url: "https://mcp.substack.com/api/v1/mcp", connect: browser,
    description: "Your publication's posts and subscribers" },
  { id: "typefully", label: "Typefully", category: "Marketing", url: "https://mcp.typefully.com/mcp", connect: browser,
    description: "Draft and schedule social posts" },
  { id: "windsor", label: "Windsor.ai", category: "Marketing", url: "https://mcp.windsor.ai", connect: browser,
    description: "Ad and marketing data from your connected sources" },
  { id: "wistia", label: "Wistia", category: "Marketing", url: "https://mcp.wistia.com/mcp", connect: browser,
    description: "Videos and how people watch them" },

  { id: "devrev", label: "DevRev", category: "Communication & support", url: "https://api.devrev.ai/mcp/v1", connect: browser,
    description: "Tickets, issues, and customer accounts" },
  { id: "featurebase", label: "Featurebase", category: "Communication & support", url: "https://mcp.featurebase.app", connect: browser,
    description: "Feedback posts, roadmap, and changelog" },
  { id: "intercom", label: "Intercom", category: "Communication & support", url: "https://mcp.intercom.com/mcp", connect: browser,
    description: "Customer conversations and contacts" },
  { id: "pylon", label: "Pylon", category: "Communication & support", url: "https://mcp.usepylon.com/", connect: browser,
    description: "Support issues, accounts, and contacts" },
  { id: "resend", label: "Resend", category: "Communication & support", url: "https://mcp.resend.com/mcp", connect: browser,
    description: "Emails, domains, and audiences" },
  { id: "slack", label: "Slack", category: "Communication & support", url: "https://mcp.slack.com/mcp",
    connect: { how: "variable", suggested: "SLACK_USER_TOKEN" },
    description: "Agents search and reply in Slack as you" },
  { id: "superhuman", label: "Superhuman Mail", category: "Communication & support", url: "https://mcp.mail.superhuman.com/mcp", connect: browser,
    description: "Search, draft, and send email" },
  { id: "unthread", label: "Unthread", category: "Communication & support", url: "https://app.unthread.io/api/mcp", connect: browser,
    description: "Support conversations from Slack and email" },

  { id: "brex", label: "Brex", category: "Finance", url: "https://api.brex.com/mcp", connect: browser,
    description: "Expenses, cards, and budgets" },
  { id: "gocardless", label: "GoCardless", category: "Finance", url: "https://mcp.gocardless.com", connect: browser,
    description: "Direct debit payments, mandates, and customers" },
  { id: "mercury", label: "Mercury", category: "Finance", url: "https://mcp.mercury.com/mcp", connect: browser,
    description: "Bank accounts and transactions" },
  { id: "paypal", label: "PayPal", category: "Finance", url: "https://mcp.paypal.com/mcp", connect: browser,
    description: "Invoices, orders, and transactions" },
  { id: "plaid", label: "Plaid", category: "Finance", url: "https://api.dashboard.plaid.com/mcp/", connect: browser,
    description: "Integration health, usage, and logs" },
  { id: "ramp", label: "Ramp", category: "Finance", url: "https://ramp-mcp-remote.ramp.com/mcp", connect: browser,
    description: "Company spend, cards, and bills" },
  { id: "razorpay", label: "Razorpay", category: "Finance", url: "https://mcp.razorpay.com/mcp", connect: browser,
    description: "Payments, orders, refunds, and payouts" },
  { id: "square", label: "Square", category: "Finance", url: "https://mcp.squareup.com/mcp", connect: browser,
    description: "Payments, orders, items, and customers" },
  { id: "stripe", label: "Stripe", category: "Finance", url: "https://mcp.stripe.com", connect: browser,
    description: "Customers, payments, and subscriptions" },

  { id: "ifttt", label: "IFTTT", category: "Automation", url: "https://ifttt.com/mcp", connect: browser,
    description: "Applets across your connected services" },
  { id: "make", label: "Make", category: "Automation", url: "https://mcp.make.com", connect: browser,
    description: "Run and manage your scenarios" },
  { id: "zapier", label: "Zapier", category: "Automation", url: "https://mcp.zapier.com/api/v1/connect", connect: browser,
    description: "Actions across the apps in your Zapier account" },
];

/// The three Carbon talks to itself, each with a page of its own.
const BUILTINS = [
  { id: "github", label: "GitHub", category: "Development", description: "Pull requests, checks, and issues, through your GitHub CLI sign-in" },
  { id: "linear", label: "Linear", category: "Planning & docs", description: "Issues in the sidebar, the composer, and every session" },
  { id: "board", label: "Carbon Board", category: "Communication & support", description: "Channels your agents post to and follow" },
] satisfies { id: string; label: string; description: string; category: Category }[];

/// Every integration, A to Z. Each name is also its row's `data-setting`, which
/// is what Settings search lands on, so `SETTINGS_TABS` takes its rows from here.
export const INTEGRATIONS: { id: string; label: string; description: string; category: Category }[] =
  [...BUILTINS, ...SERVICES].sort((a, b) => a.label.localeCompare(b.label));

export const serviceOf = (id: string) => SERVICES.find(s => s.id === id);

/// An address without its query or trailing slash, since a hand-added server
/// often carries a project in the query and is still the same service.
function endpoint(url: string | null) {
  try {
    const { host, pathname } = new URL(url ?? "");
    return host + pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/// `mcp.eu.pendo.io` → `pendo`, which a provider's regions and org addresses share.
function site(url: string | null) {
  try {
    return new URL(url ?? "").hostname.split(".").at(-2) ?? null;
  } catch {
    return null;
  }
}

/// The server behind a service in Carbon's own list, whatever it was named. A
/// service whose address differs per org matches on the `base` they all share,
/// and one the reader named after the service matches anywhere on its site.
/// `foreign` is a server that only shares the name, which this page must not
/// sign in to or remove.
export function findServer(group: McpSource | undefined, { id, url, connect }: Pick<Service, "id" | "url" | "connect">): { server?: McpServerEntry; foreign: boolean } {
  const base = connect.how === "app" && connect.base ? endpoint(connect.base) + "/" : null;
  const reaches = (address: string | null) => base ? !!address?.startsWith(base) : address === endpoint(url);
  const same = group?.servers.filter(s => s.transport !== "stdio" && reaches(endpoint(s.url))) ?? [];
  const server = same.find(s => s.name === id) ?? same[0];
  if (server) return { server, foreign: false };
  const named = group?.servers.find(s => s.name === id);
  return { server: named, foreign: !!named && (named.transport === "stdio" || site(named.url) !== site(url)) };
}

/// What Connect writes to Carbon's MCP config.
/// `secret` is the key itself, or the variable's name where the service reads one.
export function serverFor({ id, url, connect }: Service, secret = ""): McpServerEntry {
  const value = connect.how === "key" ? connect.prefix + secret.trim()
    : connect.how === "variable" ? "Bearer ${" + secret + "}" : null;
  return {
    name: id, url, transport: "http", enabled: true, inherited: false, command: null, args: [], env: [],
    headers: value ? [{ name: "Authorization", value }] : [],
  };
}

/// A server with its key replaced, keeping the other headers the reader set.
export function withKey(server: McpServerEntry, { headers }: McpServerEntry): McpServerEntry {
  return { ...server, headers: [...server.headers.filter(h => h.name.toLowerCase() !== "authorization"), ...headers] };
}

/// The reader's own app, as Carbon saves it beside the server.
export function appFor(clientId: string, clientSecret: string): McpApp {
  return { clientId: clientId.trim(), callbackPort: CALLBACK_PORT, ...(clientSecret.trim() && { clientSecret: clientSecret.trim() }) };
}

/// The integrations a search leaves, matched word by word on name, line and category.
export function matchIntegrations<T extends { label: string; description: string; category: string }>(all: T[], query: string): T[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return all.filter(i => {
    const text = `${i.label} ${i.description} ${i.category}`.toLowerCase();
    return terms.every(term => text.includes(term));
  });
}
