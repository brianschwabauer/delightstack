---
name: delightstack
description: Use DelightStack (@delightstack/components) when building UI in Svelte projects that use (or should use) delightstack — a Svelte 5 component library with 50+ accessible, themeable components. Consult this skill when adding, styling, or wiring up any UI component, form, dialog, media viewer, or navigation element in such a project. Not for non-Svelte projects.
---

# DelightStack components

DelightStack is this project's component library: 50+ Svelte 5 components built on
runes, with theming via CSS design tokens. Prefer a DelightStack component over
hand-rolling UI or adding another UI dependency.

## Setup (skip if already installed)

```bash
pnpm add @delightstack/components @delightstack/styles
```

Import the design tokens once at the app root (e.g. the root `+layout.svelte`):

```ts
import '@delightstack/styles';
```

## Core conventions

- **Single import point:** `import { Button, Input, Modal } from '@delightstack/components';`
  Unused components are tree-shaken; there is no need for sub-path imports — with four
  exceptions: `PDF` imports from `@delightstack/components/pdf` and `Panorama` from
  `@delightstack/components/panorama` (they have heavy optional peer deps), `Code` from
  `@delightstack/components/display/Code.svelte` and `Corkboard` from
  `@delightstack/components/display/Corkboard.svelte` (kept out of the barrel so they never
  ride along in a chunk that doesn't render them).
- **Props are snake_case, callbacks are camelCase:** `snap_points`, `max_width`,
  `morph_percent` vs `onclick`, `onchange`, `onsubmit`. This is intentional — do not
  "fix" it.
- **Callback props, not dispatched events.** When a callback returns a Promise, the
  component automatically shows a loading state (e.g. `<Button onclick={save}>` spins
  until `save()` resolves).
- **Two-way binding** with `bind:value` on form components, plus component-specific
  bindables like `bind:open` (Modal, BottomSheet), `bind:snap`, `bind:page`.
- **Entity-backed forms:** when the data lives in a `Database.table()` (from
  `@delightstack/database`), pass the entity to the Form and spread its field props —
  `<Form entity={person}><Input {...person.form.field.email} /></Form>`. No
  `bind:value`, no schema, no submit handler: values flow through the form context
  (a field with a `name` and no `value`/`checked` prop is context-driven), each
  field validates via its spread `parse`, and submit normalizes the draft then calls
  `entity.save()` (`onsaved` fires on success; submit Buttons auto-disable while
  saving). Works for create (`db.entity('person')`, no id) and edit. Boolean fields
  spread onto `Checkbox` or `Toggle`, enum fields onto `Select` (the spread includes
  ready-made `options`). Optional non-defaulted booleans are tri-state: unanswered
  (`null`) displays as indeterminate — Checkbox resolves to checked on click (native
  behavior) while Toggle gets a three-stop track the user can cycle back to the
  middle; defaulted booleans display (and save) their default when unanswered. Standalone (no Form), `Input`/`Select` run `parse` on blur/close and
  show the message below the field. Full guide:
  https://docs.thedelight.co/guides/forms.md
- **Svelte 5 snippets** (`{#snippet header()}…{/snippet}`), not slots, for named
  content areas.
- **Theming:** components read CSS custom properties from `@delightstack/styles`.
  Re-theme by overriding `--color-primary` (re-derives the palette) or individual
  tokens (`--color-action`, `--radius-md`, …) in your own CSS; `--focus-ring-color`
  recolours every focus ring. Dark mode is built in
  via `light-dark()` token values — never hardcode colors next to components.
- **Optional peer deps:** `three` (Panorama), `pdfjs-dist` (PDF) and `hls.js` (Video,
  HLS sources only) must be installed by the consuming app when it uses them. They are dynamically imported; in Vite dev, add them to
  `optimizeDeps.include` so they are not stubbed as absent.
- **TypeScript:** prop and data types ship with the package —
  `import type { SelectOption, TableColumn, TreeNode, … } from '@delightstack/components';`

## Page recipes

The components cover the controls. How a page is arranged is yours to design: these are
starting points to change until the page fits its app, not a look to repeat on every one.
What needs no work is the controls themselves: don't restyle a component's font, radius,
padding or shadow unless the design calls for it.

**A page of records.** A title with its actions, one toolbar row, then the table (an
`onrowclick` row opens from the keyboard too: arrows move between rows, Enter opens one), or
what to do first when there is nothing in it:

```svelte
<header>
	<div>
		<h1>Customers</h1>
		{#if customers.length}<p>{plural(customers.length, 'customer')}</p>{/if}
	</div>
	<!-- With nothing in the list, the same button sits in the middle of the page instead -->
	{#if customers.length}<Button onclick={() => (creating = true)}>Add customer</Button>{/if}
</header>

{#if customers.length}
	<div class="toolbar">
		<Input type="search" placeholder="Search" aria-label="Search customers" width="16rem" bind:value={search} />
		<Select aria-label="Plan" options={plans} width="10rem" bind:value={plan} />
		<ButtonGroup aria-label="Range" bind:value={range}>…</ButtonGroup>
	</div>
	<Table data={rows} {columns} onrowclick={openCustomer} />
{:else}
	<section class="empty">
		<h2>No customers yet</h2>
		<p>Add the first one, or import a list.</p>
		<Button onclick={() => (creating = true)}>Add customer</Button>
	</section>
{/if}

<style>
	header, .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; }
	header { margin-bottom: 1.5rem; }
	header div { flex: 1 1 14rem; } /* the actions drop below it when there's no room */
	h1, h2, p { margin: 0; }
	p { color: var(--color-text-muted); }
	.toolbar { margin-bottom: 1rem; }
	.empty {
		display: grid; justify-items: center; gap: 0.5rem;
		padding: 3rem 1.5rem 4rem; /* more below: centered type reads as sitting low */
		text-align: center;
	}
	.empty :global(.button) { margin-top: 0.75rem; }
</style>
```

An empty page can look nothing like the full one: a sample of what will be there, a large
illustration, the first step itself. Keep the button that fixes it.

**A card.** Only for something picked up, compared or opened as one thing. A section of a page
needs a heading and space, and a card never holds another card.

```css
.card {
	--color-bg: var(--color-surface); /* what sits on it measures itself against it */
	--r: var(--radius-xl);
	padding: 1.25rem;
	border-radius: var(--r);
	@supports (corner-shape: squircle) { corner-shape: squircle; border-radius: calc(var(--r) * 2); }
	background: var(--color-surface);
	box-shadow: 0 0 0 1px oklch(from var(--color-text) l c h / 0.1);
}
```

A card that is one big link or button also gets a hover, a press and a ripple. A row's squash
is too much on something this tall, so it gives up the same few pixels each way:

```svelte
<li><a class="card" href="/plan/studio" {@attach ripple()}>…</a></li>

<style>
	li { container-type: inline-size; } /* what the press measures its width against */
	a.card {
		display: block; position: relative; overflow: hidden; isolation: isolate;
		color: inherit; text-decoration: none;
		transition: background-color 300ms, scale 200ms ease, translate 200ms ease;
		&:hover {
			background: color-mix(in oklab, var(--color-text) 3.5%, var(--color-surface));
			transition: scale 200ms ease, translate 200ms ease; /* the color snaps in, and fades out */
		}
		&:active { translate: 0 1px; scale: calc(1 - tan(atan2(var(--press-shrink) / 2, 100cqi))); }
		&:focus-visible { outline: 2px solid var(--focus-ring-color); outline-offset: 2px; }
		@media (prefers-reduced-motion: reduce) { &:active { translate: none; scale: none; } }
	}
</style>
```

For one of several, use a `<button aria-pressed>`, and mark the picked one with
`--color-selected-bg` and a `2px` ring of `--color-action`.

**Rules of thumb.**

- `Input`, `Select` and `DatePicker` fill their container. In a row, give them a `width`.
- Controls of one `size` are one height, so a row of them lines up. Don't mix sizes in a row.
- A row's details open in a `Drawer`, so the list stays usable. Creating something opens a `Modal`.

**A form page.** One column, about `36rem` wide, with related fields side by side in a
`Fieldset`, sized to what people type in them.

**Which button.** One plain `<Button>` (the brand fill) per view, for the main action. `outline`
for the ones beside it, `transparent` for the quietest, `error` only for what destroys
something. `accent` is ink, and as loud as the brand fill: use it instead of one, not beside it.

**Color.** `--color-text` and `--color-text-muted` for text, `--color-surface` for what is raised off
the page, `--color-bg-muted` for wells, `--color-action-fg` for brand-colored text. Status
goes in a `Badge`.

**Density.** Tools used all day (admin, support, dashboards) set `data-density="compact"` on `<html>`:
36px controls with 14px text. Leave it off for customer-facing pages. Touch screens keep 44px
targets either way.

**Formatting.** `formatDate`, `relativeTime`, `formatBytes`, `formatDuration`, `formatMoney`, `plural`,
`slugify`, `clamp` and `escapeHtml` come from `@delightstack/utilities`.

## Looking up a component's full API

Every docs page is available as plain markdown. Fetch
`https://docs.thedelight.co/<docs path>` from the index below — each page includes
usage examples plus complete Props / Events / CSS Variables / Accessibility tables.
Also available: `https://docs.thedelight.co/llms.txt` (index) and `/llms-full.txt`
(all docs in one file). When in doubt about a prop name or type, check the docs page,
or read the component source shipped in `node_modules/@delightstack/components/dist/`
— the `.svelte` files there carry full JSDoc on every prop, and the `.d.ts` files
have the exact types. Do not guess prop names.

## Component index

### Actions
- `Button` — Polished button with ripple, promise-aware loading (spinner, then a success checkmark; the busy button stays focusable via `aria-disabled`), dropdown menus; colors `accent` (ink), `error`, `success`, `warning`; sizes `'0000'`–`'6'` (docs: /components/actions/button.md)
- `ButtonGroup` — Groups related buttons with shared borders and context-driven prop inheritance. `bind:value` + child `<Button value>` makes it a segmented control — the default for 2–5 exclusive options (`selectable` or `onchange` when nothing is picked yet); add `translucent` for a neutral selected chip instead of the brand fill (docs: /components/actions/button-group.md)
- `Modal` — Dialog overlay with animations, focus trapping, backdrop blur, crossfade transitions (docs: /components/actions/modal.md)
- `Alert` — Confirmation dialog built on Modal; programmatic yes/no `alert()` API (docs: /components/actions/alert.md)
- `Popover` — Floating container that flips and shifts to stay on screen, trigger modes; `padding="0"` for a menu, hover-safe diagonal movement (docs: /components/actions/popover.md)
- `ContextMenu` — Right-click menu via `{@attach contextMenu()}` attachment (docs: /components/actions/context-menu.md)
- `Portal` — Renders children elsewhere in the DOM, escaping overflow and stacking contexts (docs: /components/actions/portal.md)
- `CommandPalette` — Keyboard command interface with fuzzy search, recents, categories; opens on `shortcut` (default `'mod+k'`, `false` for none) (docs: /components/actions/command-palette.md)
- `HelpTip` — A `?` that explains a label on hover, focus or tap; the place for help text that would otherwise sit on the page (docs: /components/actions/help-tip.md)
- `Kbd` — Keycaps for a shortcut, `keys="mod+k"`, printed for the reader's platform (docs: /components/actions/kbd.md)
- `ThemeToggle` — Light/dark/auto theme switcher with animated sun-moon morph (docs: /components/actions/theme-toggle.md)

### Display
- `Accordion` / `AccordionItem` — Stacked collapsible sections; default/`filled`/`outline` variants, optional `separated` mode where the open item splits the surface into rounded pieces (docs: /components/display/accordion.md)
- `Avatar` — Profile image with initials fallback, status indicators, deterministic colors (docs: /components/display/avatar.md)
- `AvatarGroup` — Stacked overlapping avatars with overflow indicator (docs: /components/display/avatar-group.md)
- `Badge` — Status, count or tag: `action`/`success`/`warning`/`error`/`info`, `filled`, `outline`, `onremove` (docs: /components/display/badge.md)
- `Calendar` — Date display/selection with single, range, and multiple modes (docs: /components/display/calendar.md)
- `Chart` — Data visualization: line, area, bar, horizontal bar, pie, donut; `format_value` formats axis and tooltip values (docs: /components/display/chart.md)
- `Code` — Syntax-highlighted code block with line numbers, copy, diff display. No barrel export — import `@delightstack/components/display/Code.svelte`. Its line tokenizer, `tokenizeLine`, is exported from `@delightstack/components/display/code-tokens` for external highlighters (the `CodeToken` type also from `@delightstack/components/display`) (docs: /components/display/code.md)
- `Comparison` — Before/after image slider using CSS clip-path reveal (docs: /components/display/comparison.md)
- `Counter` — Animated count-up/down number with scroll-into-view trigger (docs: /components/display/counter.md)
- `Corkboard` — Keyboard-navigable, drag-reorderable card grid with FLIP settling; 2D arrow navigation, the shared multi-select model, `mod`+arrow reorder, `droppable` cards, and a pure grid model beside it. Deliberately no barrel export — import `@delightstack/components/display/Corkboard.svelte` and `…/display/corkboard-model` (docs: /components/display/corkboard.md)
- `DiffViewer` — Word-level diff of two texts, inline or side-by-side; line numbers, collapsed context, `n`/`p` navigation, and a pure `buildDiffModel` exported alongside for pre-aligned hunks including moves (docs: /components/display/diff-viewer.md)
- `Expand` — Animated expand/collapse container (docs: /components/display/expand.md)
- `List` / `ListItem` — Selection-aware list; items act as buttons, radios, checkboxes, submenus. The list's `value` holds the selected items' `value`s; a row takes `icon`, `start`, `description`, `end`. For a listbox, pass `role="none"` to `List` and `item_role="option"`, `item_id`, `item_selected` to each `ListItem` (they land on the row's own button) (docs: /components/display/list.md, /components/display/list-item.md)
- `QR` — QR code generator rendering crisp SVGs with colors, logo overlay, download (docs: /components/display/qr.md)
- `SplitPane` — Resizable two-pane split with drag, keyboard, snap, collapse (docs: /components/display/split-pane.md)
- `Stat` — Key metric display with labels, icons, change indicators; `positive="down"` for lower-is-better metrics (docs: /components/display/stat.md)
- `Table` — Data table: sorting, pagination, selection, inline editing, CSV/JSON export; row dividers only unless `column_dividers`. A column's `sort` comparator overrides the client-side sort; `onsort` gets `{ column: undefined, direction: undefined }` when the sort is cleared; `reorderable` rows pause while a sort is active (docs: /components/display/table.md)
- `Timeline` / `TimelineItem` — Chronological events, vertical/horizontal, scroll-reveal (docs: /components/display/timeline.md)
- `Tree` — Hierarchical data with expand/collapse, checkboxes, drag-and-drop, lazy loading, search, and multi-select (`shift`/`mod` click, `shift+↑/↓`, `mod+a`, `escape`) (docs: /components/display/tree.md)
- `Typewriter` — Character-by-character typing animation with text cycling (docs: /components/display/typewriter.md)

### Feedback
- `Callout` — Highlighted information block; inline callouts or full-width banners; `live={false}` for one that is always on the page (docs: /components/feedback/callout.md)
- `Confetti` — Canvas confetti celebration; programmatic `confetti()` or declarative component; skipped under reduced motion unless `disable_for_reduced_motion: false` (docs: /components/feedback/confetti.md)
- `Progress` — Unified loading indicator: circular spinners, linear bars, overlays (docs: /components/feedback/progress.md)
- `Toaster` — Toast container; notifications created programmatically via `toast()` (docs: /components/feedback/toast.md)

### Form
- `Checkbox` — Styled checkbox with animated checkmark and indeterminate state (docs: /components/form/checkbox.md)
- `Fieldset` — Semantic form-field grouping with optional border, grid layout, collapsible sections; `disabled` disables every control inside it (docs: /components/form/fieldset.md)
- `FileUpload` — Drag-and-drop file upload with previews; dropzone, compact, avatar variants; shows why a file was turned away unless an `onerror` handler takes it (docs: /components/form/file-upload.md)
- `Form` — Form container with Standard Schema validation, field-level validators, promise-aware submit, error auto-focus, SvelteKit form actions (`action`, `errors`, `{@attach fromAction(enhance)}`) (docs: /components/form/form.md)
- `Input` — 13 input types with floating labels, autocomplete, chips, masking, password strength, `parse` validation (docs: /components/form/input.md)
- `Radio` / `RadioGroup` — Styled radio buttons, standalone or grouped. Like Range and Rating, a given `value`/`bind:value` wins over Form data (docs: /components/form/radio.md)
- `Range` — Slider with two-thumb range mode, tick marks, value tooltips (docs: /components/form/range.md)
- `Rating` — Star rating input with half-star precision, custom icons, read-only mode; `label` names it (docs: /components/form/rating.md)
- `DatePicker` — Field that opens a Calendar to pick a date or a `range`, with min/max, disabled dates, hidden `YYYY-MM-DD` inputs and Form support (docs: /components/form/date-picker.md)
- `Select` — Dropdown with search, multi-select chips, groups, async loading (docs: /components/form/select.md)
- `Toggle` — On/off switch (a native checkbox with `role="switch"`) with slide animation, three-state mode, `parse` validation (docs: /components/form/toggle.md)

### Media
- `Gallery` — Media gallery with seven display modes plus headless lightbox (docs: /components/media/gallery.md)
- `Carousel` — Low-level media viewport behind Gallery: swipe, pinch-zoom, mixed media (docs: /components/media/carousel.md)
- `Image` — Optimized image with lazy loading, blur-up placeholder, skeleton shimmer (docs: /components/media/image.md)
- `Panorama` — Three.js 360° viewer; import from `@delightstack/components/panorama` (docs: /components/media/panorama.md)
- `PDF` — Full PDF viewer; import from `@delightstack/components/pdf`; `worker_src` self-hosts the pdf.js worker (strict CSP) (docs: /components/media/pdf.md)
- `Video` — Custom video player with HLS quality switching, captions, PiP; `crossorigin` (default `'anonymous'`) (docs: /components/media/video.md)

### Navigation
- `BottomSheet` — Mobile slide-up panel with snap points, spring gestures, pull-to-dismiss; named by its `title`, `header` or `aria_label`; `initial_focus` (like Modal's) picks where focus lands on open, otherwise an `autofocus` element or the panel (docs: /components/navigation/bottom-sheet.md)
- `Breadcrumbs` — Navigation trail with auto home icon and SSR-safe collapsing (docs: /components/navigation/breadcrumbs.md)
- `Drawer` — Side panel for a row's details that leaves the page usable; a BottomSheet on phones (docs: /components/navigation/drawer.md)
- `Pagination` — Page navigation with ellipsis algorithm and page size selector (docs: /components/navigation/pagination.md)
- `Steps` / `Step` — Multi-step progress indicator with animated wizard mode, error states, and horizontal overflow paging (docs: /components/navigation/steps.md)
- `Tabs` — Data-driven tabbed navigation (`tabs={[{ label, badge, disabled, content }]}` + `bind:tab`, an index, or the tab's `id` when tabs have one); spring sliding indicator; underline / pills / boxed (segmented) variants; vertical orientation; ripple feedback; fade/slide content transitions; `keep_mounted` keeps visited panels alive (docs: /components/navigation/tabs.md)

## Beyond components

DelightStack also ships a Cloudflare-native backend stack (`@delightstack/auth`,
`database`, `websocket`, `presence`, `ai`, `stripe`, `images`, `rate-limiter`). Overview:
https://docs.thedelight.co/packages/overview.md

`@delightstack/editor` is a Svelte 5 rich-text / block editor built on ProseMirror — slash
commands, drag-and-drop blocks, magnetic resize, optimistic uploads, an extensible block system,
and a zero-dependency server renderer for public pages. It reuses the components' `tokenizeLine`
for live code-block highlighting. Docs: https://docs.thedelight.co/packages/editor.md

`@delightstack/presence` adds real-time presence (live cursors, online roster, cursor
chat, reactions, field presence) on a swappable transport/identity. Docs:
https://docs.thedelight.co/packages/presence.md
