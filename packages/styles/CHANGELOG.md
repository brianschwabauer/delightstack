# @delightstack/styles

## 1.6.3

### Patch Changes

- bbd1cae: A link without a class is underlined in dev too. The Vite plugin names Svelte's scope class `s-<hash>` in dev and `svelte-<hash>` in a build, and the rule only knew the second, so links in styled components had no underline until the app was built.

## 1.6.2

### Patch Changes

- 9e06ebd: Published straight from the repository's release workflow with npm trusted publishing, without a stored token.

## 1.6.1

### Patch Changes

- 21fcaaf: An anchor without a class is now styled as a text link: `--color-action-fg`, underlined (`from-font` thickness, 0.15em offset), and a 2px underline on hover. Before, the base `a` rule gave every link the text color with no underline, so a link in a paragraph or a list looked exactly like the words around it. Anchors with a class keep the plain style. The class Svelte adds for scoped styles doesn't count as one, so a nav or card link styled as `nav a { … }` in a component now gets the color and underline unless its own rule sets `color` and `text-decoration`, or the anchor has a class.

## 1.6.0

### Minor Changes

- 07fa6a1: Defaults that need less overriding:

  - Body text and headings use the system sans-serif font. Set `--font-display` for a separate heading font
  - Darker text ink, and dark-mode surfaces, hovers and wells that can be told apart
  - A bright brand color (OKLCH lightness 0.72 and up, such as amber) stays bright and gets dark text, instead of turning brown
  - The focus ring follows the brand color
  - `--color-info`, with `-text`, `-fg` and `-bg`
  - `data-density="compact"` for tools used all day: 36px controls with 14px text
  - Controls are at least 44px tall on touch screens

  Removed, all unused: `--color-bg-7` to `-18`, `--color-accent-fg`, `--layer-base`, `--layer-dropdown`, `--layer-max`, `--duration-slower`, `--tracking-normal`, `--tracking-wide`, `--tracking-wider`, `--breakpoint-*`, the `.loading` class and the `spinAround` keyframes.

## 1.5.0

### Minor Changes

- 09a846e: `.press`: the press effect of delightstack's list rows (down 2px, width shrinking by `--press-shrink`, height squashed to `--press-scale-y`) for an app's own cards, rows and options. The element's parent needs `container-type: inline-size` for the width to shrink by `--press-shrink`.

## 1.4.1

### Patch Changes

- 0ea3809: Disabled fills (`--color-action-disabled`, `--color-accent-disabled`, `--color-error-disabled`, `--color-success-disabled`, `--color-warning-disabled`) and their `-text-disabled` labels share one recipe: a pale chip in light mode and a deep one in dark, with a faint trace of the colour's own hue, and a label at 3:1 or more against it. A disabled error button had been a barely lighter red that looked ready to press, a disabled warning button in dark mode had a label at 1.5:1, and a disabled accent button was under 3:1 in both schemes.

## 1.4.0

### Minor Changes

- c8f1fc9: actions, feedback, navigation: one Escape press now closes one layer. Modal, Alert, BottomSheet and CommandPalette handle Escape on keydown, only when they are the top overlay and the key wasn't already handled, and consume it; Toast's Escape-to-dismiss waits until no overlay is open. Popover closes on Escape keydown and consumes it only while open, so a Popover inside a Modal no longer closes the Modal with it.

  New options: `ButtonGroup` `selectable` (a segmented control with nothing picked yet; an `onchange` handler does the same), `CommandPalette` `shortcut` (default `'mod+k'`, `false` turns it off), `Tabs` `keep_mounted` (visited panels stay mounted, hidden and inert), `BottomSheet` `aria_label` and `initial_focus` (as on Modal; by default an element inside the sheet that already has focus or carries `autofocus` keeps it, otherwise the panel takes it), `Callout` `live` (default `true`; `false` drops the live-region role), and the `disable_for_reduced_motion` confetti option. `@delightstack/styles` adds `--focus-ring-color`, which every focus ring in these components uses.

  Accessibility: Modal is labelled by its title, its close button is named, and `modal_id` is now the dialog's `id`; Alert is an `alertdialog` labelled by its title and described by its message. BottomSheet is named, keeps focus inside while blocking and returns it on close. A Button whose promise `onclick` is running, and Pagination's Prev/Next at the first or last page, stay focusable (`aria-disabled`) instead of dropping focus to the page; the busy Button keeps its focus ring. A disabled link Button loses its `href`, a disabled split Button disables its dropdown trigger, and an icon Button is named by its tooltip. Popover's click trigger gets `aria-expanded`/`aria-controls`, and `open_on_focus` no longer strips an author's own `tabindex`. Breadcrumb separators are no longer list items. Back toasts' controls leave the tab order, and keyboard focus inside the toasts pauses their countdown (focus left by a mouse click doesn't, so the toast still times out). With `keep_mounted`, a tab's `aria-controls` names its panel only while that panel is rendered. Tabs, a segmented ButtonGroup, Pagination and Progress keep their state visible in forced-colors mode.

  Fixes: Callout renders visible in server HTML (no shift on hydration, shown without JavaScript) and animates in only when it is mounted on the client rather than hydrated, decided per callout, so the first callout to appear after load animates too. CommandPalette's arrow keys follow the grouped order on screen, and the page doesn't scroll behind it. ThemeToggle reads the stored theme before the first paint (no sun-to-moon animation on load) and keeps every toggle on the page and in other tabs in step. Confetti honours `disable_for_reduced_motion={false}`, runs at the same speed on 120 Hz displays and clears its `onend` timer on unmount. BottomSheet releases its drag listeners and text-selection lock if destroyed mid-drag. Button sizes `'0000'` and `'000'` get a real font size. The reduced-motion spinner keeps turning. Steps' edge fade is eased, its pager shadow is light-mode only, and the current step no longer pulses. The boxed Tabs thumb's corners are concentric with the track.

### Patch Changes

- 6e97deb: utilities: `createDevRpcHandler(request, bindings, env)` now takes the worker env as a third argument and answers 404 unless `env.DEV` is `true` or `'true'`; pass `env` and set `DEV=true` in `.dev.vars` to keep the local RPC bridge working. `DelightError` no longer imports zod: it recognises Zod errors by shape, and `parseSchema` accepts any schema with a `parse` method (zod is no longer a dependency). `generateID` and `generateTimestampID` use `crypto.getRandomValues` with unbiased selection (falling back to `Math.random` only where the platform refuses it, such as a Cloudflare Worker's module scope), and timestamp IDs never sort before an earlier ID from the same process. The `tooltip` attachment now shows on keyboard focus (`:focus-visible`, including focus inside a wrapper host), hides on blur and Escape, describes its host with `aria-describedby` only while showing (on the single control inside a role-less wrapper), and names only an unnamed button or link with `aria-label`, so a labelled input keeps its label. `mutationObserver` observes children, attributes and text by default (it threw before), accepts `options`, and debounces for real. Also fixed: `hexToRgb` for `#rgb`/`#rgba`/`#rrggbbaa`, the OKLCH to RGB round trip, `parseUrl` keeping an explicit `http://`, `encodeWebsafeBase64` with non-Latin-1 text (now UTF-8; `decodeWebsafeBase64` falls back to one character per byte for data that isn't valid UTF-8, so binary and older Latin-1 values still decode), `ripple` on the Space key, `fitText` re-arming its observers, `truncateText` working on text instead of HTML, `onDragDropFile` calling `onDrag(true)` when the target changes, reading folders past 100 entries, and drawing its indicator with existing tokens.

  styles: `global.css` no longer references the undefined `--link` variable.

  components, presence: `.svelte` subpath exports now carry a `types` condition; components no longer lists a nonexistent `src/lib` in `files`.

  images: drop the unused `zod` dependency.

## 1.3.1

### Patch Changes

- b6db3c7: Reduced motion: transitions are now 0s instead of 0.01ms. Every element defaults to `transition-property: all`, so the 0.01ms duration turned each style change on each element into a one-frame transition, and a layout read straight after a change (a `getBoundingClientRect()`, a scroll anchored to a new size) saw the old value. `transitionend` no longer fires with reduced motion on; code waiting for it needs a timeout fallback, as Table and the ripple already have.

## 1.3.0

### Minor Changes

- ba8a51d: One "selected" colour: new `--color-selected-bg` and `--color-selected-text` tokens (a tint of the action colour by default) style every selected state. An `active` uncoloured Button (outline, transparent, translucent), the chosen option of a ButtonGroup and an `active` ListItem now match, instead of three different grey washes; the accent/error/success/warning variants keep their own colour. A selected ListItem no longer looks like a hovered one (both were the same 6% wash), and hovering it keeps its selected colour.

## 1.2.1

### Patch Changes

- fb1fb4b: ListItem's ripple now lives inside the row that the press scales, so the ripple and the highlight shrink together instead of showing two different boxes. Checkbox and Radio play their spring animation whenever their state changes, including when a parent sets it (List's checkbox and radio modes, "select all", a group value set from outside). Radio's reduced-motion rules now cover a standalone Radio too. tokens.css turns off the mobile tap-highlight box for the whole page.

## 1.2.0

### Minor Changes

- d5e18d9: Two accessibility fixes in the token layer, both found by measuring rather than by looking.

  **`--color-error-fg`, `--color-warning-fg` and `--color-success-fg`.** The three feedback colours
  were surfaces with no foreground counterpart, which left every consumer wanting a red failure line
  with two options and neither of them legible: `--color-error` measures 3.82:1 as small text on the
  light page ground and 3.59:1 on a warmer one, and `--color-warning` is **2.10:1 and 1.97:1** —
  against a 4.5:1 floor; `--color-error-text` is derived at 96% lightness for the _filled_ surface
  and lands around 1.05:1 on the page. The new variants use `--color-action-fg`'s clamps verbatim —
  `min(l, 0.5)` on light grounds, `max(l, 0.65)` on dark — and measure 4.72:1 – 8.65:1 over twelve
  cells (three colours, four themes). The base tokens keep their meaning: a border, a fill, a tinted
  ground.

  Two things surfaced while measuring, both worth a decision rather than a patch here. The clamps are
  now written out a **third** time inside the package — `Callout` re-derives them as `--callout-fg`
  to get a legible foreground for its tinted surface — which is what a missing token looks like from
  the inside. And `--color-action-fg` on `--color-action-bg` measures **4.48:1** on the light branch,
  two hundredths under the floor: a default `Callout`'s title and icon on its own ground. Lifting the
  clamp to `min(l, 0.48)` or dropping `--color-action-bg`'s mix from 14% to 13% clears it; neither is
  done here, because it changes a colour every consumer already ships.

  **A focus ring that can be seen.** `*:focus-visible` was `outline: none` plus a 1px box-shadow in
  `--color-border`, which is 1.71:1 against the light page and 1.62:1 against a warm one. WCAG 1.4.11
  asks 3:1 of a focus indicator and 2.4.13 asks two pixels of it, so that rule was a suppression with
  a decoration where the replacement should be — and it is the _default_, so what it left uncovered
  was every control nobody had thought about, which is exactly the set a keyboard user gets stranded
  in. It is now a 2px `--color-action` outline at a 1px offset (4.78:1 – 5.27:1). An outline rather
  than a box-shadow, so it survives `overflow: hidden` and follows `border-radius`.

  **Migration — one line, and it is not the one you would guess.** A component that draws its own
  focus ring with a `box-shadow` must also declare `outline: none` in that rule (or in a rule for the
  same element that outranks `*:focus-visible`). Specificity alone does **not** save it: the two rules
  set _different properties_, so a higher-specificity `box-shadow` ring does not displace the global
  `outline` — both apply, and the control gets two rings.

  Every component in this package was audited against that rule and **none of them needed changing**:
  each one that draws a box-shadow ring already carries `outline: none` on the element, written to
  suppress the user-agent ring and now doing double duty (`Checkbox`, `Radio`, `Tabs`, `Table`,
  `Tree`, `Accordion`, `Avatar`, `AvatarGroup`, `Calendar`, `Comparison`), and `ListItem`'s rings
  hang off inputs that are `opacity: 0`. Verified in a browser against the built stylesheets rather
  than by reading the cascade. `Input` and `CommandPalette` were the two whose protection was a
  specificity accident — a bare `input` selector outranking `*:focus-visible` by a single element —
  and both now restate the suppression on `:focus-visible` so the intent survives a selector change.
  `Tree` keeps its `:not(.pointer-focus)` guard on the ring while suppressing the outline
  unconditionally, which is what stops a modifier-held multi-select click flashing a ring.

- a6807b5: Design audit of the token layer.

  - **Contrast:** status fills (`--color-error`, `--color-success`) and the dark-mode action color now pass WCAG AA with their text in both schemes, and form controls get a new `--color-border-control` that meets the 3:1 boundary rule (the decorative `--color-border` doesn't). Success shifts slightly toward blue-green.
  - **Accent is an ink color:** near-black in light mode, near-white in dark, instead of a muted brand tint that read as disabled.
  - **Warning** gains `-disabled`, `-active` and `-text*` tokens so it works as a button color.
  - **Shadows are light-mode only.** In dark mode every `--shadow-*` layer is transparent; raised surfaces separate from the page with a 1px outline instead.
  - **Type and motion:** small text sizes nudged up, `--space-2-5` (12px) added, `--ease-default`/`--ease-out` are now quart-out, and `--ease-out-strong` (quint-out) and `--ease-settle` are new.

## 1.1.2

### Patch Changes

- 58bc069: Text selected inside a field — `input`, `textarea`, a `contenteditable` editor — is a light tint of the
  action color with the normal text color, instead of the page's full action fill. Select-all on focus
  (and a double-click) covered the whole value, and the floated label beside it, in a hard block.

## 1.1.1

### Patch Changes

- 2dc1c9c: Selected Button and focused field contrast:

  - Selected (`active`) outline and transparent Buttons get their own, deeper wash instead of sharing the hover tint. They no longer look merely hovered in a ButtonGroup, and they stay visible with a dark brand color in dark mode. Hovering a selected button no longer fades it back to the hover tint.
  - Icon-only end buttons in an attached ButtonGroup split their extra width across both sides (slightly more on the rounded end), so the icon sits centered in its segment instead of being pushed toward the group's middle.
  - Input and Select draw their focus border and floated label in `--color-action-fg` instead of `--color-action`, so focusing a field brightens it in dark mode rather than dimming it.

## 1.1.0

### Minor Changes

- 12d7e4b: Fix low-contrast action-colored text and icons (most visibly in dark mode) when the brand seed is dark. `--color-action` is a _surface_ token — its lightness is clamped to a mid band (dark 0.4–0.6) so it reads as a fill under `--color-action-text`. Several components were using it directly as a **foreground** color on the neutral page/card background, which only stays legible when the seed happens to be light: the default `#10a6c4` seed squeaks past AA at ~4.9:1, but a dark seed lands at the clamp floor and drops to ~2:1 (failing WCAG AA).

  New semantic tokens `--color-action-fg` / `--color-accent-fg` (styles) provide a lightness-lifted foreground — the same lift the outline `Button` already applies to its own text — so accent text/icons stay ≥4.5:1 regardless of how dark `--color-primary` is. Components now use them wherever action/accent is text or an icon on a neutral surface: `Tabs` (active label + underline indicator), `Callout` (icon/title/dismiss/accent-bar, via a derived `--callout-fg`), `Stat`, `Code`, `PDF`, `Table` (pending status), `Fieldset` (hover), `FileUpload` (browse link), and `Toast` (info/loading). Paired backgrounds, borders, and focus rings still use `--color-action` unchanged.

### Patch Changes

- 0549bda: Press (`:active`) effects on large, full-width elements (Table rows, ListItems, Tree rows, Accordion headers, CommandPalette items, Select options) now use a two-axis scale instead of a uniform ratio: horizontally the element gives up a fixed `--press-shrink` (new token, default 20px) of width no matter how wide it is — computed as `1 - tan(atan2(var(--press-shrink), 100cqi))` — so a full-page row's edges never pull in by ~9% of a huge width; vertically it squashes by `--press-scale-y` (new token, default 0.85), which is what makes the press read as a press. All of these also share a consistent 2px downward nudge. Small controls (Button, chips, Tabs, Checkbox, etc.) are unchanged. Table's drag-lift start scale mirrors the new formula from the scroller width. Accordion headers now also play the standard ripple on click, matching ListItem/Button.

## 1.0.0

### Major Changes

- 8420739: First stable release (1.0.0). The DelightStack packages now version together at a coordinated, stable 1.0. This bump declares the public API of each package stable; individual packages may not have changed since their previous release.
