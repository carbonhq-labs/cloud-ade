## Workflow

Run each command below as `carbon canvas --canvas NAME …`, for example `carbon canvas --canvas NAME page list`. Find the name with `carbon canvas list`. Capitals stand for your own values.

1. Orient with small reads. Run `page list`, then `layer tree --page PAGE --depth 1` for the outline. Go deeper with `layer tree LAYER`, `layer find --name 'Card*'` or `layer info LAYER --no-images`. When the user says "this", run `view selection`. It needs the Carbon window open on this canvas. Look with `screenshot LAYER` and open the PNG. The PNG is larger than the layer where a stroke, a shadow or a child shows outside it, so take positions and sizes from the layers, not from the picture. Learn the design system from `token list` and `fonts --used`. Don't read the whole canvas: a large one returns megabytes, and so does `layer info` or `effect list` without `--no-images` on a layer with an image, video or React code. If you need every layer of a page, run `read --page PAGE --no-images`. It isn't a canvas file, so never write it back. If the user hasn't supplied a system, post a short brief in chat before the first edit. Name the mood, the role of each palette color, the type scale, and how the layout directs attention.
2. Build in the open frame. Write one visual group per call with `preview layer html PAGE --parent FRAME --file group.html`. Add pages and tokens to the same draft with `preview page` and `preview token`. Give the header its structure and text before moving to the next section. Adjust with `preview layer` and `preview effect`, using the returned layer IDs. Style several layers at once with `preview layer style A --also B opacity=60%`, restack with `preview layer order A front`, and wrap with `preview layer group A B`. When you have several edits ready, send them together with `preview batch`: one line each, `{NAME}` for the ID an earlier line returned. Keep text, frames, and shapes editable. Use images for references or individual assets.
3. After each section, run `preview screenshot LAYER`, open the PNG, and run the Review checklist. Check structure with `preview layer tree LAYER`. Fix the affected layer in place and check it again.
4. Finish with `preview save` to commit the draft together, or `preview cancel` to discard it. Do this before you end your turn. An unfinished draft keeps its frames locked until the user chooses Keep or Discard. The user can edit the rest of the canvas while you draft, and stop you: if a command says so, end your turn without drafting there again.

A batch reads and saves the canvas once and undoes as one step. If a line fails, none apply and the error names it.

```
carbon canvas --canvas NAME preview batch - <<'EOF'
card = layer add Frame PAGE --parent FRAME --name Card
title = layer add Text PAGE --parent {card}
layer text {title} "Your order"
layer style {title} fontSize=24px fontWeight=600
layer flow {card} vertical
EOF
```
