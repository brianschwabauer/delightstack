---
'@delightstack/styles': minor
---

Defaults that need less overriding:

- Body text and headings use the system sans-serif font. Set `--font-display` for a separate heading font
- Darker text ink, and dark-mode surfaces, hovers and wells that can be told apart
- A bright brand color (OKLCH lightness 0.72 and up, such as amber) stays bright and gets dark text, instead of turning brown
- The focus ring follows the brand color
- `--color-info`, with `-text`, `-fg` and `-bg`
- `data-density="compact"` for tools used all day: 36px controls with 14px text
- Controls are at least 44px tall on touch screens

Removed, all unused: `--color-bg-7` to `-18`, `--color-accent-fg`, `--layer-base`, `--layer-dropdown`, `--layer-max`, `--duration-slower`, `--tracking-normal`, `--tracking-wide`, `--tracking-wider`, `--breakpoint-*`, the `.loading` class and the `spinAround` keyframes.
