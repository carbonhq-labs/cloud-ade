# Canvas tools

Run one tool per command. `carbon canvas tools` lists them, and
`carbon canvas tools NAME` prints one tool's exact fields. Pass the fields as a
JSON object:

```sh
carbon canvas --canvas Demo tool context '{"op":"getSelection"}'
carbon canvas --canvas Demo tool edit --file transaction.json
carbon canvas --canvas Demo tool writeHtml '{"parentId":"F"}' --html card.html
carbon canvas --canvas Demo tool getWebScreenshot '{"rootId":"F"}' --out card.png
```

`--file -` or `--stdin` reads the fields from stdin. A picture in the answer is
saved and its path printed: open it with your image tool. Carbon fills in
`designId`, so leave it out. A tool that fails exits with its message.

## Tool mapping

The `carbon canvas tools` lists the callable tools. Names in the `op` column are
operation selectors, not callable tool names. This guide uses operation notation:
`listPages {designId}` means call `context` with
`{"op":"listPages","designId":"…"}`. For grouped tools, pass the original
operation name in `op` and its fields alongside `op`, never inside `args`.
Standalone tools take their original fields without `op`.

| Grouped tool | `op` values |
|---|---|
| `context` | `getSelection`, `listPages`, `listAgents` |
| `inspect` | `getTreeSummary`, `getWebDocument`, `getWebHTML`, `getWebCSS`, `getComputedStyles`, `listVariables`, `getPlayState`, `getPlayUrl` |
| `catalog` | `listFramePresets`, `searchIcons`, `listShaders`, `listAssets`, `checkFonts`, `listComponents`, `getComponent`, `previewComponentSync`, `listIconLibraries`, `previewIcons`, `listUiKits` |
| `review` | `listComments`, `waitForComments`, `getCommentContext` |
| `design` | `createPage`, `createFrame`, `finishWork` |
| `edit` | `editLayer`, `styleTextRange`, `applyWebTransaction`, `setVariables`, `setInteractions`, `styleIcon`, `styleShader` |
| `insert` | `insertIcon`, `insertThree`, `insertShader`, `insertSvg`, `captureWebsite`, `addUiKit`, `insertUiKit` |
| `comment` | `createComment`, `replyToComment`, `editCommentMessage`, `reactToComment`, `claimComment`, `resolveComment` |
| `sync` | `importComponent`, `linkComponentUsage`, `confirmComponentSync` |

**Standalone:** `getWebScreenshot`, `exportCode`, `writeHtml`, `setText`,
`resetInstance`, `exportDesign`, `replaceIcon`,
`uploadAsset`.

## Argument catalog

The `carbon canvas tools` gives the callable schemas. Group schemas enumerate `op`
values, and group descriptions show operation signatures (`?` means optional).
Tables list per-operation fields; add `op` for grouped calls as shown above.
Some operations require one of several optional fields: `claimComment` needs
`commentId` or `commentIds`, and `createComment` needs `anchor` or `nodeId`.

For fields described as generic objects, read
transactions (`carbon canvas guide schema`), prototype interactions (`carbon canvas guide prototypes`),
assets (`carbon canvas guide assets`), or comment anchors and markup (`carbon canvas guide workflows`).

## Read and orient

| Operation | Required arguments | Optional arguments |
|---|---|---|
| `getSelection` | — | `designId`, `strict`, `compact`, `limit`, `maxBytes`, `cursor` |
| `getTreeSummary` | `designId` | `rootId`, `depth`, `pageId`, `query`, `field`, `property`, `limit`, `maxBytes`, `cursor` |
| `getWebDocument` | `designId` | `rootId`, `fields`, `nodesOnly`, `nodeIds`, `ifChangedSince`, `limit`, `maxBytes`, `cursor` |
| `getWebHTML` | `designId` | `rootId`, `maxBytes` |
| `getWebCSS` | `designId` | `rootId`, `maxBytes` |
| `getComputedStyles` | `designId`, `nodeIds` | `includeSources`, `partial` |
| `checkFonts` | `families` | `weight`, `style`, `sample` |
| `listAgents` | `designId` | — |
| `getPlayState` | `designId` | — |
| `getPlayUrl` | `designId`, `rootId` | `device`, `compare` |

`getPlayUrl` (top-level frame, 8 hours) returns a link that opens only on this
computer. Do not present it as a web share link.

## Edit and author

| Operation | Required arguments | Optional arguments |
|---|---|---|
| `applyWebTransaction` | `designId`, `expectedRevision`, `transaction` | `dryRun`, `checkOverflowIn`, `verbose` |
| `writeHtml` | `designId`, `html` | `parentId`, `pageId`, `replaceId`, `label`, `expectedRevision`, `idempotencyKey`, `cssScope`, `preview` |
| `editLayer` | `designId`, `expectedRevision`, `nodeId`, `action` | `idempotencyKey`, `mapIds`, `targetId`, `position` |
| `setText` | `designId`, `nodeId`, `text` | `expectedRevision`, `idempotencyKey` |
| `styleTextRange` | `designId`, `nodeId`, `start`, `end`, `expectedRevision`, `idempotencyKey` | `color`, `fontWeight` |
| `setInteractions` | `designId`, `nodeId`, `interactions` | `expectedRevision` |
| `listVariables` | `designId` | — |
| `setVariables` | `designId` | `modes`, `deleteModes`, `variables`, `rename`, `changedOnly` |
| `listComponents` | `designId` | — |
| `getComponent` | `designId` | `componentId`, `instanceId`, `includeCode`, `format` |
| `importComponent` | `designId`, `symbol`, `code`, `expectedRevision` | `repository`, `path`, `componentId`, `baseRevision`, `css`, `dependencies`, `defaults`, `options`, `reviewedBaseline`, `confirmed` |
| `linkComponentUsage` | `designId`, `instanceId`, `expectedRevision` | `path`, `owner`, `code`, `tag`, `key`, `baseRevision`, `unlink`, `confirmed` |
| `previewComponentSync` | `designId`, `scope`, `code` | `instanceId`, `componentId`, `usageCode`, `variantName`, `variantValue`, `proposedDefinition`, `includeSlots` |
| `confirmComponentSync` | `designId`, `scope`, `code`, `previewId`, `expectedRevision`, `confirmed`, `appliedFiles` | `instanceId`, `componentId`, `usageCode`, `variantName`, `variantValue`, `proposedDefinition`, `includeSlots` |
| `resetInstance` | `designId`, `instanceId`, `expectedRevision` | `slot`, `dryRun`, `confirmed` |

The table lists unconditional schema requirements. Choose the other inputs by intent:

- `getComponent` needs `componentId` for a definition or `instanceId` for a placed use.
  Pass `format: "effect-ui"` to return the definition as Effect UI instead of TSX.
  With `includeCode:false`, check `instance.textBindings` without the code. A
  prop and its visible text may differ. Changing that prop clears its mapped
  text overrides. To reveal the existing value without resetting the slot or
  other props, use `instance.clearOverride` on that live `nodeId`.
- `resetInstance` previews with `dryRun:true`. Show the changes and get
  approval before passing `confirmed:true` at the same revision. Omit `slot`
  only for a whole-instance reset.
- `linkComponentUsage` needs `path`, `owner` and `code` to link, or `unlink:true` and `confirmed:true` to disconnect the use.
- Preview `instance` with `instanceId` and the usage file as `code`. Preview `component` with `componentId` (or `instanceId` to promote its overrides) and the definition file. For `variant`, pass `instanceId`, a new `variantValue`, the definition file as `code` and `usageCode` if the usage is in another file. `variantName` defaults to `variant`.
- After approval and applying the exact preview, repeat **all original preview inputs** with `previewId`, `expectedRevision`, `confirmed:true` and `appliedFiles` mapping each edited path to its complete updated contents.

## Pages and frames

| Operation | Required arguments | Optional arguments |
|---|---|---|
| `listPages` | `designId` | — |
| `createPage` | `designId` | `name`, `width`, `height`, `background`, `open` |
| `listFramePresets` | — | `group` |
| `captureWebsite` | `designId`, `url` | `pageId`, `replaceId`, `expectedRevision`, `width`, `height`, `fullPage`, `waitMs` |
| `createFrame` | `designId` | `preset`, `statusBar` (`carbon canvas guide authoring`), `width`, `height`, `name`, `pageId`, `left`, `top` |
| `finishWork` | `designId` | — |

## Shaders and assets

| Operation | Required arguments | Optional arguments |
|---|---|---|
| `listIconLibraries` | — | — |
| `searchIcons` | — | `query`, `library`, `variant`, `limit` |
| `previewIcons` | `icons` (1–12 choices with library, name and optional variant) | `size` (12–64) |
| `replaceIcon` | `designId`, `nodeId`, `expectedRevision`, `confirmed`, `library`, `name` | `variant` |
| `insertIcon` | `designId`, `library`, `name` | `parentId`, `pageId`, `color`, `size`, `strokeWidth`, `variant` |
| `insertSvg` | `designId`, `svg` | `name`, `parentId`, `pageId`, `size`, `color`, `left`, `top` |
| `styleIcon` | `designId`, `nodeId` | `color`, `size`, `strokeWidth`, `variant` |
| `listUiKits` | — | `kit`, `component`, `find` |
| `addUiKit` | `registry` | — |
| `insertUiKit` | `designId` | `code`, `component`, `kit`, `props`, `example`, `open`, `parentId`, `pageId`, `left`, `top`, `width`, `expectedRevision`, `idempotencyKey`, `preview` |
| `listShaders` | — | `compact`, `shader` |
| `insertThree` | `designId`, `code` | `name`, `parentId`, `pageId`, `replaceId`, `width`, `height`, `left`, `top`, `expectedRevision`, `idempotencyKey` |
| `insertShader` | `designId`, `shader` | `parentId`, `pageId`, `width`, `height`, `left`, `top`, `params` |
| `styleShader` | `designId`, `nodeId` | `width`, `height`, `params` |
| `listAssets` | — | `designId` |
| `uploadAsset` | `designId`, `name`, `data` | `idempotencyKey` |

## Review and delivery

| Operation | Required arguments | Optional arguments |
|---|---|---|
| `listComments` | `designId` | `nodeId`, `pageId`, `author`, `status`, `agent`, `includeHtml` |
| `waitForComments` | `designId` | `nodeId`, `pageId`, `author`, `timeoutMs`, `agent`, `includeImage` |
| `getCommentContext` | `designId` | `commentId`, `threadId`, `includeImage`, `includeActivity`, `attachmentId` |
| `createComment` | `designId`, `body` | `nodeId`, `anchor`, `markup` |
| `replyToComment` | `designId`, `commentId`, `body` | — |
| `editCommentMessage` | `designId`, `commentId`, `messageId`, `body` | — |
| `reactToComment` | `designId`, `commentId`, `messageId` | `agree` |
| `claimComment` | `designId` | `commentId`, `commentIds` |
| `resolveComment` | `designId`, `commentId` | `resolved`, `transactionIds` |
| `getWebScreenshot` | `designId` | `rootId`, `width`, `pixelRatio`, `previewScale`, `maxPixels`, `region` |
| `exportDesign` | `designId`, `format` | `styling`, `path`, `confirmed`, `rootId`, `rootIds` (PDF decks only), `width`, `pixelRatio`, `embedFonts`, `fullCss` |
| `exportCode` | `designId` | `rootId`, `format`, `language`, `path`, `fullCss` |

## Read results before continuing

- `getWebDocument` returns `status: "ready"`, `designId`, `name`, `revision`,
  and `document`.
- A whole design is large. Name the parts you need with `getWebDocument` `fields`
  (`nodes`, `roots`, `stylesheets`, `components`, `instances`, `metadata`), or
  read one frame's rules with `getWebCSS` and `rootId`. Set `maxBytes` (about four
  per token) when you don't know the size. Over it, `getWebDocument`, `getWebHTML`
  and `getWebCSS` return `status: "tooLarge"` with `bytes` and the `layers` to scope to.
- `applyWebTransaction` returns `applied`, `revision`, and on success
  `changedNodeIds`. Read the full result when `applied` is false. A valid dry
  run, a stale revision, and a convenience tool no-op are distinct results.
  On a dry run check both `valid` (document) and `fresh` (revision).
- `writeHtml` takes **one** of `parentId`, `pageId`, `replaceId`, or none
  for Page 1. It and `setText` accept an optional `expectedRevision` and
  `idempotencyKey`. A duplicate returns the original receipt, including
  `rootIds` for HTML, not a new change. Read `currentRevision` for the head.
  Use `preview:"frame"` for the enclosing frame PNG after the receipt.
  `preview:"final"` also ends presence when `preview.complete` is true.
  Inspect the image. If rendering failed after saving, retry the screenshot only.
- `getComputedStyles` separates authored `inline`, winning `styles`, and
  `effective` values including inherited type. Ask for `includeSources:true`
  to identify the declaring node, rule, shorthand, priority and active tokens.
  For direct text, `renderedFonts` reports selected families and weights.
  A substitution is reported even without `includeSources`; don't assume
  a CSS request means the corresponding font is available.
- Writers can return revision fields directly or inside `result`. Use the
  returned revision for that target or refresh it with `getWebDocument`.
- `listAssets` returns asset IDs, URLs, media types, names, and sizes. The
  optional `designId` narrows the library to that design’s uploads and shared
  assets. Asset uploads and comment writes do not advance canvas revisions.
- `exportDesign` returns inline SVG as UTF-8 and PDF as base64 in `data`. Pass an absolute `path` for file output and inspect `complete` before delivery. Use `pdf` for a single page.
- For a PDF deck (`carbon canvas guide assets`), verify `pdf-deck` and `rootIds` in the current schema via `carbon canvas tools`. Use `format: "pdf-deck"` with `rootIds` and omit `rootId`. Never fall back to `pdf`. Before delivery, check `pageCount` and `pages[].rootId` against the requested count and order.
- `finishWork` accepts only `designId` and ends your presence for that design.
