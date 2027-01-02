import guide from "./summarize.md?raw";

export type Exchange = {
  prompt: string;
  reply: string;
  run?: { command: string; output: string };
};

const summary = guide.split("```json\n")[1].split("\n```")[0];

export const conversation: Exchange[] = [
  {
    prompt: "Build a small offline example for HandoffSDK. I want to see what the next agent gets when I hand over a task.",
    reply: "I’ll use the bundled `examples/task.json`. It describes a retry bug and includes a short conversation, a next step and a list of requested services.\n\nShould the example print a plain text summary or JSON?",
  },
  {
    prompt: "JSON. I want to pipe it into another tool later.",
    reply: "I’ll send one JSON object to stdout and errors to stderr. That keeps the output readable in a terminal and safe to parse from another process.",
  },
  {
    prompt: "What’s actually in this task?",
    run: { command: "node -p 'Object.keys(require(\"./examples/task.json\"))'", output: "[ 'goal', 'messages', 'next', 'services' ]" },
    reply: "The goal is to **finish the retry fix in the HTTP client**. The conversation ends with a failing request that returned `429` and a `Retry-After` header. The next agent should review the staged diff and run the retry tests.",
  },
  {
    prompt: "Don’t dump the conversation. Show how many messages came from each side.",
    reply: "I’ll keep three counts under `messages`. For this task they look like this.\n\n```json\n{ \"total\": 2, \"user\": 1, \"assistant\": 1 }\n```",
  },
  {
    prompt: "Actually keep the last message too. It explains why we stopped.",
    reply: "Added `lastMessage` with its original role and text. This way the next agent sees the failure without having to read the entire exchange.",
  },
  {
    prompt: "What happens if I hand off a task before the first reply?",
    reply: "A single user message becomes the last message. If the transcript is completely empty, all three counts are zero and `lastMessage` is `null`.\n\nI’ll cover the empty case in a test.",
  },
  {
    prompt: "Make the example runnable straight from a fresh checkout. No install or build.",
    reply: "The script uses Node’s built-in file and path utilities. From the project root, run\n\n```sh\nnode examples/summarize.mjs\n```\n\nIt reads the sample next to the script. It doesn’t need a token or an SDK build.",
  },
  {
    prompt: "Try it from a different directory.",
    run: { command: "cd docs && node ../examples/summarize.mjs", output: summary },
    reply: "It picked up the same task from inside `docs/`. The default path is relative to the script, so changing the working directory doesn’t change the sample.",
  },
  {
    prompt: "If I pass a path explicitly, use my working directory instead.",
    reply: "Done. An explicit path goes straight to the file reader. Only the default uses the script’s location.\n\n```sh\nnode examples/summarize.mjs ./my-task.json\n```",
  },
  {
    prompt: "Can I import it without the example printing anything?",
    run: { command: "node -e 'import(\"./examples/summarize.mjs\")'", output: "" },
    reply: "Yes. Importing the module produced no output. You can pass an object directly to the exported function.\n\n```js\nimport { summarize } from \"./examples/summarize.mjs\"\n\nconst result = summarize(task)\nconsole.log(result.messages.total)\n```",
  },
  {
    prompt: "Check what we do with malformed input. I don’t want a partial summary.",
    reply: "The script validates the goal, messages, next step and service names before it writes anything. An empty goal exits with code `1` and leaves stdout empty. The diagnostic includes the file path so you can find the bad input.",
  },
  {
    prompt: "And the service names? I don’t want the example contacting any of them.",
    reply: "The names are copied from the task. This sample requests `openai`, `anthropic` and `github`. The script reads one local file and never connects to those services.",
  },
  {
    prompt: "Show me the full output now.",
    run: { command: "node examples/summarize.mjs", output: summary },
    reply: "Here’s the complete JSON from the bundled example.\n\n```json\n" + summary + "\n```",
  },
  {
    prompt: "Put that in the quickstart. Start with the command and keep the import example below it.",
    reply: "The quickstart now shows the command, its output and how to pass another file. The import example comes next, followed by validation rules and the test command.",
  },
  {
    prompt: "Add a small diagram for someone skimming the guide.",
    reply: "I added an SVG above the first command. It follows the task from the input file through validation and counting to the JSON output. A note below the diagram explains what happens on invalid input.",
  },
  {
    prompt: "Make sure the diagram works offline too.",
    reply: "The labels and arrows are part of the SVG. It uses system fonts and doesn’t load external images. The guide links to the diagram in the same folder.",
  },
  {
    prompt: "Run just the tests for this example.",
    run: { command: "node --test test/summarize.test.mjs", output: "✔ summarize prints the bundled task as JSON\n✔ summarize handles an empty transcript\n✔ summarize rejects invalid context and exits nonzero\n\nℹ tests 3\nℹ pass 3\nℹ fail 0" },
    reply: "**3 tests passed.** The first checks the complete JSON, the second checks an empty conversation and the third verifies that invalid input produces a nonzero exit code.",
  },
  {
    prompt: "Does the failure test check stdout too?",
    reply: "Yes. It starts the CLI with an invalid file, then checks all three outcomes.\n\n- Exit code is `1`.\n- Stdout is empty.\n- Stderr explains that the goal must be a nonempty string.",
  },
  {
    prompt: "What changed outside the example?",
    reply: "Only the quickstart, its diagram and the test file. The package manifest and SDK implementation are untouched. The example runs directly with Node.",
  },
];
