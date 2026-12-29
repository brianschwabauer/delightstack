---
'@delightstack/styles': patch
---

An anchor without a class is now styled as a text link: `--color-action-fg`, underlined (`from-font` thickness, 0.15em offset), and a 2px underline on hover. Before, the base `a` rule gave every link the text color with no underline, so a link in a paragraph or a list looked exactly like the words around it. Anchors with a class keep the plain style. The class Svelte adds for scoped styles doesn't count as one, so a nav or card link styled as `nav a { … }` in a component now gets the color and underline unless its own rule sets `color` and `text-decoration`, or the anchor has a class.
