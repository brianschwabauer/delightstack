# @delightstack/styles

Global CSS for the [Delightstack](https://thedelight.co) — OKLCH design tokens, generated color
scales, and base styles that the `@delightstack/components` library is built against.

## Install

```bash
pnpm add @delightstack/styles
```

## Usage

Import the stylesheet once, at the root of your app:

```ts
import '@delightstack/styles';
// or explicitly:
import '@delightstack/styles/global.css';
```

This defines the `--color-*` token scales (derived from `--color-primary` via `oklch(from …)`),
light/dark `color-scheme`, and base element styles.

Need the tokens but not the base element styles (e.g. you're dropping them into an existing design
system)? Import the pieces directly:

```ts
import '@delightstack/styles/tokens.css'; // design tokens only
import '@delightstack/styles/scrollbar.css'; // styled-native scrollbar baseline
```

## Cascade layers

`global.css` puts everything it sets on real elements — the reset and the base element styles —
inside `@layer delight.reset`, `@layer delight.base`, and `@layer delight.utilities`. Unlayered
rules always beat layered ones, so **your own styles win without specificity battles or
`!important`** — just write normal CSS:

```css
/* No fight with the base styles — your rule is unlayered, so it wins. */
a {
	color: rebeccapurple;
}
```

Want all of Delightstack to sit below your own layered styles? Order the parent layer once:

```css
@layer delight, app;
/* ...your styles in `app` now outrank everything Delightstack ships. */
```

Two things are deliberately left **unlayered** so they stay hard to override: the
`prefers-reduced-motion` reset and the `!important` `.mobile-only` / `.mobile-hidden` utilities.

The design **tokens** (`tokens.css`) are plain custom properties on `html`, also unlayered —
override any of them with normal specificity (see below).

## Links

An anchor without a class is styled as a text link: `--color-action-fg`, underlined, with a
thicker underline on hover. An anchor with a class keeps the plain base style, `--color-text` with
no underline. The class Svelte adds for scoped styles doesn't count, so a nav or card link styled
as `nav a { … }` in a component needs its own `color` and `text-decoration: none`, or a class. The
rule sits in the base layer with the specificity of a bare `a`, so any rule of your own overrides
it.

## Press effect

Give a custom pressable (a card, a row, an option) the press delightstack's own list rows have:

```svelte
<button class="press card">…</button>
```

It drops 2px and squashes: the width gives up `--press-shrink` (20px), and the height scales to
`--press-scale-y` (0.85). Set either on the element to tune it.

The width is measured against the nearest inline-size container, so give the element's parent
`container-type: inline-size`, with the element filling it:

```css
.cards {
	display: grid;
	container-type: inline-size;
}
```

Without a container the window's width is used instead, and a narrow element barely narrows (a
320px card on a 1280px window gives up 5px). Containment stops a parent from taking its width from
its content, so use it on a list, a grid or a grid cell, not on a shrink-wrapped box. The class
eases `translate` and `scale`; an element with a `transition` of its own adds
`translate 200ms ease, scale 200ms ease` to it.

## Theming

Every token is derived from a single brand seed. Override it (and, optionally, the neutral/secondary
seeds) on `:root` to recolor the whole system:

```css
:root {
	--color-primary: #7c3aed; /* the whole ramp, charts, actions… all follow */
}
```

## Light & dark mode

Theming tokens are `light-dark()` values, so the active scheme is driven by the `color-scheme`
property — there is no `.dark` class. By default the tokens follow the OS preference. To force a
scheme, set `data-theme` on `<html>` (or on any subtree — `color-scheme` inherits, so you can theme
just one section):

```html
<html data-theme="dark">
  <!-- forced dark, regardless of OS -->
</html>
```

Toggle it from JS for a manual switch:

```ts
document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
// remove it to fall back to the OS preference:
delete document.documentElement.dataset.theme;
```

## Documentation

Full docs: <https://docs.thedelight.co>

## License

MIT © Brian Schwabauer
