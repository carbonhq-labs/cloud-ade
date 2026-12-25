## Styles

Read the canvas tokens with `carbon canvas --canvas NAME token list` before choosing values. Reuse a token wherever its role matches. On a new canvas, start with only the roles the design needs, such as surface, text, and accent. Create missing tokens first, with `preview token add` when you are drafting. Link repeated styles to those tokens.

Before styling text, run `carbon canvas --canvas NAME fonts --used` and prefer those families, then check each new family with `carbon canvas fonts FAMILY` on the machine rendering the canvas. If you cannot verify a custom face, use the board's default. Set type sizes by role and carry them across sections.
