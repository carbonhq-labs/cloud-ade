# Summarize a task offline

`examples/summarize.mjs` reads a task context file and prints a short JSON summary. It needs only Node 24. It does not need a build, a network connection or the SDK.

![task.json flows through summarize.mjs into a JSON summary](summarize.svg)

## Run it

From the repository root:

```sh
node examples/summarize.mjs
```

This prints the summary of `examples/task.json`:

```json
{
  "goal": "Finish the retry fix in the HTTP client.",
  "next": "Review the staged diff and run the retry tests.",
  "messages": {
    "total": 2,
    "user": 1,
    "assistant": 1
  },
  "lastMessage": {
    "role": "assistant",
    "text": "The failing case is a 429 with Retry-After."
  },
  "services": [
    "openai",
    "anthropic",
    "github"
  ]
}
```

Pass a path to summarize another context file:

```sh
node examples/summarize.mjs path/to/context.json
```

## Use it from code

```js
import { summarize } from "./examples/summarize.mjs"

const summary = summarize({ goal: "Ship it.", messages: [], next: "", services: [] })
console.log(summary.messages.total)
```

## Validation

The input follows the context fields in `FORMAT.md`. The goal must be a nonempty string. Each message must have the role `user` or `assistant` and a text string. The next step must be a string. Service names must have 1 to 48 lowercase letters, digits or hyphens. If the input is invalid, the script writes the reason to stderr, prints nothing to stdout and exits with status 1.

## Test it

```sh
node --test test/summarize.test.mjs
```
