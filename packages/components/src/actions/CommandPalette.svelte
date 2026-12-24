<script lang="ts" module>
	import type { Component } from 'svelte';

	/** An option/command in the command palette */
	export interface CommandOption {
		/** Unique identifier for the command */
		id: string;

		/** Display title of the command */
		title: string;

		/** Optional description shown below the title */
		description?: string;

		/** Category for grouping commands */
		category?: string;

		/** Optional icon component */
		icon?: Component;

		/**
		 * The keys that run this command, shown as keycaps on the row's trailing edge
		 * (e.g. `['Mod', 'K']`). Key names match case-insensitively and print as the
		 * platform writes them: `Mod` is ⌘ on Apple platforms and Ctrl elsewhere; Shift,
		 * Enter, Backspace, Tab and the arrows print as glyphs everywhere, and Ctrl and Alt
		 * as ⌃ and ⌥ on Apple. Any other key prints as given (a single letter in upper
		 * case). Display only; the palette doesn't bind them.
		 */
		shortcut?: string[];

		/** Additional search keywords */
		keywords?: string[];

		/** Whether the command is disabled */
		disabled?: boolean;

		/**
		 * Marks a command supplied by an external/async source (e.g. a server
		 * search fed by `onquery`) that is already filtered against the query.
		 * Dynamic commands bypass the fuzzy filter: while a query is present
		 * they are always shown, in the order given, after the scored static
		 * matches. Title highlighting still applies where the query matches.
		 */
		dynamic?: boolean;

		/** Called when the command is selected */
		onselect: () => void | Promise<void>;
	}

	/** Module-level recent commands tracking */
	let recentCommandIds: string[] = $state([]);

	function trackRecent(id: string, limit: number) {
		recentCommandIds = [id, ...recentCommandIds.filter((r) => r !== id)].slice(0, limit);
	}

	/**
	 * Registry of mounted palettes so only one responds to a shortcut press: of
	 * the palettes that shortcut opens, the topmost open one, or the most
	 * recently mounted one when none are open
	 */
	let paletteRegistry: Array<{
		isOpen: () => boolean;
		matches: (event: KeyboardEvent) => boolean;
	}> = [];

	function activePalette(event: KeyboardEvent) {
		// Only palettes with this shortcut: counting every palette let one mounted
		// later with another shortcut, or none, leave this one's dead
		const candidates = paletteRegistry.filter((palette) => palette.matches(event));
		for (let i = candidates.length - 1; i >= 0; i--) {
			if (candidates[i].isOpen()) return candidates[i];
		}
		return candidates[candidates.length - 1];
	}

	/** Represents a segment of text with optional highlight */
	interface TextSegment {
		text: string;
		highlighted: boolean;
	}

	/** Represents a scored search result */
	interface ScoredCommand {
		command: CommandOption;
		score: number;
		title_segments: TextSegment[];
	}

	/** What separates the words of a title or a keyword */
	const WORD_BREAK = /[\s\-_]+/;

	/** Check if characters of query appear in order within target (fuzzy) */
	function fuzzyMatch(
		query: string,
		target: string,
	): { matched: boolean; score: number; indices: number[] } {
		const lower_query = query.toLowerCase();
		const lower_target = target.toLowerCase();
		const indices: number[] = [];
		let qi = 0;
		for (let ti = 0; ti < lower_target.length && qi < lower_query.length; ti++) {
			if (lower_target[ti] === lower_query[qi]) {
				indices.push(ti);
				qi++;
			}
		}
		if (qi < lower_query.length) return { matched: false, score: 0, indices: [] };
		// Score based on how tight the match is
		const spread = indices.length > 1 ? indices[indices.length - 1] - indices[0] : 0;
		const score = Math.max(1, 10 - spread);
		return { matched: true, score, indices };
	}

	/**
	 * Whether the query's letters start at the start of a word in `target` and go on in
	 * order, moving to a later word only at its start: "kbd" and "dm" match
	 * "keyboard" and "dark mode", but "ard" doesn't.
	 */
	function matchesFromWordStart(query: string, target: string): boolean {
		const lower_query = query.toLowerCase();
		const words = target.toLowerCase().split(WORD_BREAK);
		function matchesFrom(query_index: number, word_index: number): boolean {
			for (let wi = word_index; wi < words.length; wi++) {
				let qi = query_index;
				for (let ti = 0; ti < words[wi].length && qi < lower_query.length; ti++) {
					if (words[wi][ti] === lower_query[qi]) qi++;
					else if (ti === 0) break;
				}
				if (qi === lower_query.length) return true;
				// The next letters may belong to a later word instead of this one
				for (; qi > query_index; qi--) if (matchesFrom(qi, wi + 1)) return true;
			}
			return false;
		}
		return matchesFrom(0, 0);
	}

	/**
	 * How well a query word matches a command, and which letters of the title it hit.
	 * The title ranks over the keywords, then the category, then the description. The
	 * title matches its letters in any place, but when they don't start at a word that is
	 * a guess, so it ranks last. Keywords and the category match from the start of a word
	 * or as a whole; a description is long enough to contain almost any letters in order,
	 * so only as a whole.
	 */
	function scoreCommand(
		word: string,
		command: CommandOption,
	): { score: number; title_indices: number[] } {
		const title = scoreField(word, command.title);
		if (title.score >= 40 || matchesFromWordStart(word, command.title))
			return { score: 300 + title.score, title_indices: title.indices };

		const scoreWords = (field: string) => {
			const { score } = scoreField(word, field);
			return score >= 40 || matchesFromWordStart(word, field) ? score : 0;
		};
		const keyword_score = Math.max(0, ...(command.keywords ?? []).map(scoreWords));
		if (keyword_score) return { score: 200 + keyword_score, title_indices: [] };

		const category_score = scoreWords(command.category ?? '');
		if (category_score) return { score: 150 + category_score / 2, title_indices: [] };

		const description_score = scoreField(word, command.description ?? '').score;
		if (description_score >= 40)
			return { score: 50 + description_score / 2, title_indices: [] };

		return { score: title.score, title_indices: title.indices };
	}

	/** Score a single field against a single query word */
	function scoreField(word: string, field: string): { score: number; indices: number[] } {
		const lower_word = word.toLowerCase();
		const lower_field = field.toLowerCase();

		// Exact match
		if (lower_field === lower_word)
			return { score: 100, indices: Array.from({ length: field.length }, (_, i) => i) };

		// Starts with
		if (lower_field.startsWith(lower_word)) {
			return { score: 75, indices: Array.from({ length: word.length }, (_, i) => i) };
		}

		// Word boundary match (matches at the start of a word within the field)
		const word_boundary_regex = new RegExp(
			`(?:^|[\\s\\-_])${escapeRegex(lower_word)}`,
			'i',
		);
		const boundary_match = lower_field.match(word_boundary_regex);
		if (boundary_match) {
			const start =
				boundary_match.index! + (boundary_match[0].length - lower_word.length);
			return {
				score: 60,
				indices: Array.from({ length: word.length }, (_, i) => start + i),
			};
		}

		// Contains
		const idx = lower_field.indexOf(lower_word);
		if (idx !== -1) {
			return {
				score: 40,
				indices: Array.from({ length: word.length }, (_, i) => idx + i),
			};
		}

		// Fuzzy
		const fuzzy = fuzzyMatch(word, field);
		if (fuzzy.matched) return { score: fuzzy.score, indices: fuzzy.indices };

		return { score: 0, indices: [] };
	}

	function escapeRegex(str: string): string {
		return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	}

	/** Build highlighted segments from title and matched character indices */
	function buildSegments(title: string, indices: Set<number>): TextSegment[] {
		if (indices.size === 0) return [{ text: title, highlighted: false }];
		const segments: TextSegment[] = [];
		let current_text = '';
		let current_highlighted = false;
		for (let i = 0; i < title.length; i++) {
			const is_hit = indices.has(i);
			if (is_hit !== current_highlighted && current_text) {
				segments.push({ text: current_text, highlighted: current_highlighted });
				current_text = '';
			}
			current_highlighted = is_hit;
			current_text += title[i];
		}
		if (current_text)
			segments.push({ text: current_text, highlighted: current_highlighted });
		return segments;
	}

	/** Search and score commands against the query */
	function searchCommands(commands: CommandOption[], query: string): ScoredCommand[] {
		const trimmed = query.trim();
		if (!trimmed) return [];

		const words = trimmed.split(/\s+/).filter(Boolean);
		const results: ScoredCommand[] = [];
		const dynamic_results: ScoredCommand[] = [];

		for (const command of commands) {
			// Dynamic commands are pre-filtered by their source; include them
			// as-is, highlighting only confident (non-fuzzy) title matches.
			if (command.dynamic) {
				const title_indices = new Set<number>();
				for (const word of words) {
					const title_result = scoreField(word, command.title);
					if (title_result.score >= 40) {
						for (const idx of title_result.indices) title_indices.add(idx);
					}
				}
				dynamic_results.push({
					command,
					score: 0,
					title_segments: buildSegments(command.title, title_indices),
				});
				continue;
			}
			let total_score = 0;
			let all_words_matched = true;
			const title_indices = new Set<number>();

			for (const word of words) {
				const { score, title_indices: hits } = scoreCommand(word, command);
				if (score === 0) {
					all_words_matched = false;
					break;
				}
				for (const idx of hits) title_indices.add(idx);
				total_score += score;
			}

			if (all_words_matched && total_score > 0) {
				results.push({
					command,
					score: total_score,
					title_segments: buildSegments(command.title, title_indices),
				});
			}
		}

		results.sort((a, b) => b.score - a.score);
		return [...results, ...dynamic_results];
	}
</script>

<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { fade, scale } from 'svelte/transition';
	import {
		focusTrap,
		lockBodyScroll,
		preloadFocusTrap,
		ripple,
	} from '@delightstack/utilities';
	import { portal } from './Portal.svelte';
	import { scrollbar } from './scrollbar.js';
	import Kbd from './Kbd.svelte';
	import { matchesShortcut, parseShortcut } from './shortcut-keys.js';
	import { registerOverlay } from './overlay-stack.js';

	const propId = $props.id();
	let {
		/** Controls visibility of the command palette */
		open = $bindable(false) as boolean,

		/**
		 * The search query. Bindable so a parent can prefill it (e.g. from a
		 * deep-link URL param) or mirror it elsewhere. Reset to '' when the
		 * palette closes, not when it opens, so a prefill set alongside
		 * `open = true` survives.
		 */
		query = $bindable('') as string,

		/** Available commands */
		commands = [] as CommandOption[],

		/** Input placeholder text */
		placeholder = 'Type a command or search...',

		/** Maximum number of recent commands to show */
		recent_limit = 5,

		/** How to group results */
		group_by = 'category' as 'category' | 'none',

		/** Compact spacing mode */
		dense = false,

		/** Roomy spacing mode */
		comfortable = false,

		/** Called when any command is selected */
		onselect = undefined as ((command: CommandOption) => void) | undefined,

		/**
		 * Called whenever the search query changes (including the reset to ''
		 * when the palette opens). Lets the parent feed `dynamic` commands from
		 * an async source; debouncing is the parent's responsibility.
		 */
		onquery = undefined as ((query: string) => void) | undefined,

		/**
		 * The keys that open and close the palette from anywhere on the page, joined by
		 * `+` (`'mod+k'`, `'shift+mod+p'`). `mod` is ⌘ or Ctrl. `false` turns it off.
		 */
		shortcut = 'mod+k' as string | false,

		/** Whether an external source (see `onquery`) is still searching —
		 *  shows "Searching…" instead of "No results found" while empty */
		loading = false,

		/** Element ID */
		id = propId,

		/** Additional CSS classes */
		class: class_name = '',
	} = $props();

	let selected_index = $state(0);
	// Tracks whether the highlighted row comes from keyboard navigation. When
	// true the cursor row shows a persistent highlight; pointer movement turns
	// it off so the mouse hover (instant-in, fade-out) drives the highlight
	// instead — mirroring the List/ListItem interaction.
	let keyboard_nav = $state(true);
	let is_executing = $state(false);
	let input_el = $state<HTMLInputElement | undefined>(undefined);
	let listbox_el = $state<HTMLElement | undefined>(undefined);

	const listbox_id = $derived(`${id}-listbox`);

	// Compute search results
	const search_results = $derived(searchCommands(commands, query));

	$effect(() => {
		onquery?.(query);
	});

	// Compute recent commands (when query is empty)
	const recent_commands = $derived.by(() => {
		if (query.trim()) return [];
		return recentCommandIds
			.map((rid) => commands.find((c) => c.id === rid))
			.filter((c): c is CommandOption => c != null)
			.slice(0, recent_limit);
	});

	// The flat list of commands currently visible. When there's no query,
	// recent commands are pinned at the top of the full list (not used as
	// a replacement) so users can still browse everything else.
	const visible_commands = $derived.by((): CommandOption[] => {
		if (query.trim()) return search_results.map((r) => r.command);
		if (recent_commands.length > 0) {
			const recent_ids = new Set(recent_commands.map((c) => c.id));
			const rest = commands.filter((c) => !recent_ids.has(c.id));
			return [...recent_commands, ...rest];
		}
		return commands;
	});

	// Segments map for highlighting
	const segments_map = $derived.by((): Map<string, TextSegment[]> => {
		const map = new Map<string, TextSegment[]>();
		for (const r of search_results) {
			map.set(r.command.id, r.title_segments);
		}
		return map;
	});

	// Grouped commands for display
	interface CommandGroup {
		label: string;
		commands: CommandOption[];
	}

	const grouped_commands = $derived.by((): CommandGroup[] => {
		const cmds = visible_commands;
		const has_recent = !query.trim() && recent_commands.length > 0;
		if (group_by === 'none') {
			if (has_recent) {
				const recent_ids = new Set(recent_commands.map((c) => c.id));
				const rest = cmds.filter((c) => !recent_ids.has(c.id));
				const groups: CommandGroup[] = [{ label: 'Recent', commands: recent_commands }];
				if (rest.length) groups.push({ label: '', commands: rest });
				return groups;
			}
			return [{ label: '', commands: cmds }];
		}
		const groups = new Map<string, CommandOption[]>();
		const order: string[] = [];
		// When recents exist, put them in their own pinned group at the top.
		if (has_recent) {
			order.push('__recent__');
			groups.set('__recent__', recent_commands);
		}
		const recent_ids = new Set(recent_commands.map((c) => c.id));
		for (const cmd of cmds) {
			if (has_recent && recent_ids.has(cmd.id)) continue;
			const key = cmd.category || '';
			if (!groups.has(key)) {
				groups.set(key, []);
				order.push(key);
			}
			groups.get(key)!.push(cmd);
		}
		return order.map((key) => ({
			label: key === '__recent__' ? 'Recent' : key,
			commands: groups.get(key)!,
		}));
	});

	// Rows in the order they render (grouped), which is the order the arrow keys walk
	const nav_commands = $derived(grouped_commands.flatMap((group) => group.commands));
	const nav_index = $derived(
		new Map(nav_commands.map((command, index) => [command.id, index])),
	);

	// The active descendant ID
	const active_descendant_id = $derived(
		nav_commands[selected_index]
			? `${id}-option-${nav_commands[selected_index].id}`
			: undefined,
	);

	// Reset selection when results change. The new results came from typing,
	// so hand the highlight back to the keyboard cursor — otherwise a pointer
	// that touched a row earlier leaves row 0 selected but unhighlighted, and
	// Enter runs a command the user can't see.
	$effect(() => {
		// Subscribe to visible_commands changes
		// oxlint-disable-next-line no-unused-expressions
		visible_commands;
		selected_index = 0;
		keyboard_nav = true;
	});

	/** Where focus was when the palette opened, before its input takes it */
	let opener: Element | null = null;
	/** Whether this open's focus trap was made (focus-trap loads on first use) */
	let trapped = false;
	// Before the palette renders, so a trap made as it mounts (focus-trap already
	// loaded) finds `trapped` reset and the opener noted
	$effect.pre(() => {
		if (!open) return;
		untrack(() => {
			opener = document.activeElement;
			trapped = false;
		});
	});

	/** The trap notes the focused element as it activates, which is after the input
	 * took focus when focus-trap was still loading: focus goes back to the opener */
	function returnFocusTarget(noted: HTMLElement | SVGElement) {
		return opener instanceof HTMLElement && opener !== document.body ? opener : noted;
	}

	/** A palette closed before focus-trap loaded had no trap to give focus back,
	 * which would leave it on <body>: it goes back to the opener here */
	function returnFocusWithoutTrap() {
		return () => {
			if (trapped) return;
			const active = document.activeElement;
			if (active && active !== document.body) return;
			if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected)
				opener.focus();
		};
	}

	// Focus input when opened; reset the query when closed (close() covers the
	// internal paths — this also catches the parent flipping `open` externally)
	$effect(() => {
		if (open) {
			selected_index = 0;
			keyboard_nav = true;
			is_executing = false;
			tick().then(() => input_el?.focus());
		} else {
			// Unconditional write (no read): reading query here would make the
			// effect re-run on every keystroke.
			query = '';
		}
	});

	// The open palette's place in the overlay stack, so Escape closes only the top
	// overlay when the palette and a dialog are both open
	let overlay: ReturnType<typeof registerOverlay> | undefined;
	$effect(() => {
		if (!open) return;
		const entry = registerOverlay();
		overlay = entry;
		return () => {
			entry.release();
			if (overlay === entry) overlay = undefined;
		};
	});

	// Global shortcut listener (only the active palette in the registry responds)
	const parsed_shortcut = $derived(shortcut ? parseShortcut(shortcut) : undefined);
	$effect(() => {
		const registration = {
			isOpen: () => open,
			matches: (e: KeyboardEvent) =>
				!!parsed_shortcut && matchesShortcut(e, parsed_shortcut),
		};
		paletteRegistry.push(registration);
		function handleGlobalKeydown(e: KeyboardEvent) {
			if (!registration.matches(e)) return;
			if (activePalette(e) !== registration) return;
			e.preventDefault();
			open = !open;
		}
		document.addEventListener('keydown', handleGlobalKeydown);
		return () => {
			paletteRegistry = paletteRegistry.filter((r) => r !== registration);
			document.removeEventListener('keydown', handleGlobalKeydown);
		};
	});

	function close() {
		open = false;
		query = '';
		selected_index = 0;
		is_executing = false;
	}

	function scrollSelectedIntoView() {
		tick().then(() => {
			if (!listbox_el) return;
			const active = listbox_el.querySelector(`[id="${active_descendant_id}"]`);
			if (active) active.scrollIntoView({ block: 'nearest' });
		});
	}

	function handleKeydown(e: KeyboardEvent) {
		// Keys an IME composes with (Enter confirms, Escape cancels) are its own;
		// Safari's confirming Enter comes after compositionend, so only keyCode 229
		// shows it
		if (e.isComposing || e.keyCode === 229) return;
		// Escape must work even with zero results (e.g. a query nothing matches)
		if (e.key === 'Escape') {
			if (e.defaultPrevented || (overlay && !overlay.isTop())) return;
			e.preventDefault();
			close();
			return;
		}
		const count = nav_commands.length;
		if (!count) return;

		switch (e.key) {
			case 'ArrowDown':
				e.preventDefault();
				keyboard_nav = true;
				selected_index = (selected_index + 1) % count;
				scrollSelectedIntoView();
				break;
			case 'ArrowUp':
				e.preventDefault();
				keyboard_nav = true;
				selected_index = (selected_index - 1 + count) % count;
				scrollSelectedIntoView();
				break;
			case 'Enter':
				e.preventDefault();
				if (nav_commands[selected_index] && !nav_commands[selected_index].disabled) {
					executeCommand(nav_commands[selected_index]);
				}
				break;
		}
	}

	async function executeCommand(command: CommandOption, viaPointer = false) {
		if (is_executing || command.disabled) return;

		trackRecent(command.id, recent_limit);
		onselect?.(command);

		const result = command.onselect();
		if (result instanceof Promise) {
			is_executing = true;
			try {
				await result;
				close();
			} catch {
				is_executing = false;
			}
		} else if (viaPointer) {
			// Let the click ripple finish animating before the palette unmounts.
			setTimeout(close, 220);
		} else {
			close();
		}
	}

	function getSegments(command: CommandOption): TextSegment[] {
		return segments_map.get(command.id) || [{ text: command.title, highlighted: false }];
	}

	// focus-trap loads on first use; warm it while the page is idle so the
	// first open traps focus in the same frame
	onMount(() => {
		if ('requestIdleCallback' in window) requestIdleCallback(() => preloadFocusTrap());
		else setTimeout(() => preloadFocusTrap(), 200);
	});
</script>

{#if open}
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<div
		class="backdrop"
		role="button"
		tabindex="-1"
		onclick={close}
		in:fade={{ duration: 150 }}
		out:fade={{ duration: 100 }}
		use:portal>
	</div>
	<div
		{id}
		class={['palette', class_name].filter(Boolean).join(' ')}
		class:dense
		class:comfortable
		role="dialog"
		aria-modal="true"
		aria-label="Command palette"
		data-command-palette
		in:scale={{ duration: 150, start: 0.95, opacity: 0 }}
		out:scale={{ duration: 100, start: 0.95, opacity: 0 }}
		{@attach focusTrap({
			escapeDeactivates: false,
			allowOutsideClick: true,
			returnFocusOnDeactivate: true,
			initialFocus: false,
			oninit: () => (trapped = true),
			setReturnFocus: returnFocusTarget,
		})}
		{@attach returnFocusWithoutTrap}
		{@attach () => lockBodyScroll()}
		use:portal>
		<div class="input-wrapper">
			<!-- Search icon -->
			<svg
				class="search-icon"
				xmlns="http://www.w3.org/2000/svg"
				viewBox="0 0 24 24"
				width="20"
				height="20"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round">
				<circle cx="11" cy="11" r="8" />
				<line x1="21" y1="21" x2="16.65" y2="16.65" />
			</svg>
			<input
				bind:this={input_el}
				bind:value={query}
				type="text"
				{placeholder}
				role="combobox"
				autocomplete="off"
				aria-expanded={visible_commands.length > 0}
				aria-controls={listbox_id}
				aria-activedescendant={active_descendant_id}
				aria-autocomplete="list"
				enterkeyhint="go"
				onkeydown={handleKeydown} />
			{#if is_executing}
				<div class="spinner">
					<svg
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						width="18"
						height="18"
						fill="none"
						stroke="currentColor"
						stroke-width="2.5"
						stroke-linecap="round">
						<path d="M12 2a10 10 0 0 1 10 10" />
					</svg>
				</div>
			{/if}
		</div>

		<div
			bind:this={listbox_el}
			id={listbox_id}
			role="listbox"
			aria-label="Commands"
			class="results"
			{@attach scrollbar()}>
			{#if visible_commands.length === 0}
				<div class="empty">{loading ? 'Searching…' : 'No results found'}</div>
			{:else}
				{#each grouped_commands as group}
					{#if group.label}
						<div class="group-header" role="presentation">
							{group.label}
						</div>
					{/if}
					{#each group.commands as command, group_i (command.id)}
						{@const flat_index = nav_index.get(command.id) ?? -1}
						{@const is_selected = flat_index === selected_index}
						{@const option_id = `${id}-option-${command.id}`}
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<div
							id={option_id}
							role="option"
							tabindex="-1"
							aria-selected={is_selected}
							aria-disabled={command.disabled || false}
							class="item"
							class:selected={is_selected && keyboard_nav}
							class:first-in-group={group_i === 0}
							class:last-in-group={group_i === group.commands.length - 1}
							class:disabled={command.disabled}
							onpointermove={() => {
								// pointermove, not pointerenter: rows re-rendering under a
								// still cursor (while typing) must not steal the highlight.
								if (!keyboard_nav && selected_index === flat_index) return;
								keyboard_nav = false;
								selected_index = flat_index;
							}}
							onclick={() => {
								if (!command.disabled) executeCommand(command, true);
							}}
							{@attach ripple({ enabled: !command.disabled, zIndex: 1 })}>
							{#if command.icon}
								<span class="icon">
									<command.icon />
								</span>
							{/if}
							<div class="content">
								<span class="title">
									{#each getSegments(command) as segment}
										{#if segment.highlighted}
											<mark>{segment.text}</mark>
										{:else}
											{segment.text}
										{/if}
									{/each}
								</span>
								{#if command.description}
									<span class="description">{command.description}</span>
								{/if}
							</div>
							{#if command.shortcut && command.shortcut.length > 0}
								<Kbd keys={command.shortcut} />
							{/if}
						</div>
					{/each}
				{/each}
			{/if}
		</div>
	</div>
{/if}

<style>
	.backdrop {
		position: fixed;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: var(--layer-popover);
		backdrop-filter: blur(8px);

		&::after {
			content: '';
			position: absolute;
			top: 0;
			left: 0;
			right: 0;
			bottom: 0;
			background-color: var(--color-text);
			opacity: 0.15;
		}
	}

	.palette {
		/* Clamp so an over-rounded --radius-xl can't blob this large panel — see --radius-cap. */
		--_radius: min(var(--radius-xl), var(--radius-cap, 40px));
		--color-bg: var(--color-surface);
		position: fixed;
		top: 20vh;
		left: 50%;
		transform: translateX(-50%);
		z-index: var(--layer-popover);
		width: min(600px, 90vw);
		background-color: var(--color-surface, var(--color-bg));
		border-radius: var(--_radius);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--_radius) * var(--squircle-ratio, 2));
		}
		box-shadow: var(--shadow-lg);
		border: 1px solid var(--color-border);
		display: flex;
		flex-direction: column;
		overflow: hidden;
		&.dense {
			--_radius: calc(var(--radius-lg) * 1.5);
		}
		&.comfortable {
			--_radius: var(--radius-xl);
		}
	}

	.input-wrapper {
		display: flex;
		align-items: center;
		padding: 0.75rem 1rem;
		border-bottom: 1px solid var(--color-border);
		gap: 0.75rem;

		.dense & {
			padding: 0.5rem 0.75rem;
			gap: 0.5rem;
		}

		.comfortable & {
			padding: 1rem 1.25rem;
			gap: 1rem;
		}
	}

	.search-icon {
		flex-shrink: 0;
		color: var(--color-text-muted);
	}

	input {
		flex: 1;
		border: none;
		outline: none;
		/* The global *:focus-visible ring reads as a stray box inside the
		 * already-framed palette; the input-wrapper's border is the focus cue.
		 * Restated on :focus-visible so the suppression is a decision rather than
		 * a specificity accident: `input` beats the global `*:focus-visible` by a
		 * single element, and would stop doing so the day this selector gains a
		 * parent or the global rule gains a class. */
		box-shadow: none;
		&:focus-visible {
			outline: none;
			box-shadow: none;
		}
		background: transparent;
		color: var(--color-text);
		font-size: 1rem;
		line-height: 1.5;
		padding: 0;

		&::placeholder {
			color: var(--color-text-muted);
		}

		.dense & {
			font-size: 0.875rem;
		}

		.comfortable & {
			font-size: 1.0625rem;
		}
	}

	.spinner {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		color: var(--color-text-muted);
		animation: spin 0.8s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.results {
		/* Inline-size container so the item press can compute a fixed-pixel
		   scale from 100cqi (see .item:active). Safe: this is a block child of
		   the fixed-width .palette panel, so no intrinsic sizing is lost. */
		container-type: inline-size;
		max-height: 400px;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 0.5rem 0;

		.dense & {
			padding: 0.25rem 0;
		}

		.comfortable & {
			padding: 0.75rem 0;
		}
	}

	.empty {
		padding: 2rem 1rem;
		text-align: center;
		color: var(--color-text-muted);
		font-size: 0.875rem;
	}

	.group-header {
		padding: 0.5rem 1rem 0.25rem;
		font-size: 0.7rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--color-text-muted);

		.dense & {
			padding: 0.375rem 0.75rem 0.125rem;
			font-size: 0.65rem;
		}

		.comfortable & {
			padding: 0.625rem 1.25rem 0.375rem;
			font-size: 0.72rem;
		}
	}

	.item {
		--_radius: var(--radius-lg);
		position: relative;
		display: flex;
		align-items: center;
		padding: 0.6rem 0.85rem;
		margin: 0 0.5rem;
		gap: 0.75rem;
		cursor: pointer;
		/* Square by default; the corners are rounded per group (top item rounded
		 * on top, last item rounded on the bottom) so each category reads as a
		 * connected block — the same idea as List/ListItem. */
		border-radius: 0;
		overflow: hidden;
		transition:
			translate 200ms ease,
			scale 200ms ease;

		/* Hover/selection highlight. The base overlay fades (300ms); on hover it
		 * appears instantly and fades away on leave — matching ListItem. The
		 * keyboard cursor (.selected) uses the gentle fade in both directions. */
		&::before {
			content: '';
			position: absolute;
			inset: 0;
			background-color: var(--color-text);
			border-radius: inherit;
			@supports (corner-shape: squircle) {
				corner-shape: inherit;
			}
			opacity: 0;
			transition: opacity 300ms ease;
			pointer-events: none;
		}
		&.selected::before {
			opacity: 0.06;
		}
		@media (hover: hover) {
			&:hover:not(.disabled)::before {
				opacity: 0.06;
				transition-duration: 0ms;
			}
		}

		&.first-in-group {
			border-top-left-radius: var(--_radius, 8px);
			border-top-right-radius: var(--_radius, 8px);
			@supports (corner-shape: squircle) {
				corner-shape: squircle;
				border-top-left-radius: calc(var(--_radius, 8px) * var(--squircle-ratio, 2));
				border-top-right-radius: calc(var(--_radius, 8px) * var(--squircle-ratio, 2));
			}
		}
		&.last-in-group {
			border-bottom-left-radius: var(--_radius, 8px);
			border-bottom-right-radius: var(--_radius, 8px);
			@supports (corner-shape: squircle) {
				corner-shape: squircle;
				border-bottom-left-radius: calc(var(--_radius, 8px) * var(--squircle-ratio, 2));
				border-bottom-right-radius: calc(var(--_radius, 8px) * var(--squircle-ratio, 2));
			}
		}

		&:active:not(.disabled) {
			translate: 0px 2px;
			/* Two-axis press: x gives up --press-shrink of width regardless of
			   item width (tan∘atan2 divides the two lengths; 100cqi is the
			   .results container); y squashes by Button's press ratio, which is
			   what makes the press read as a press. `scale` recedes toward the
			   item's own center, which is what the old per-item perspective
			   bought us. Plain fallback first for engines without trig/cqi. */
			scale: 0.98 var(--press-scale-y, 0.85);
			scale: clamp(0.9, 1 - tan(atan2(var(--press-shrink, 20px), 100cqi)), 1)
				var(--press-scale-y, 0.85);
		}

		&.disabled {
			opacity: 0.4;
			cursor: not-allowed;
		}

		.dense & {
			padding: 0.45rem 0.7rem;
			gap: 0.5rem;
		}

		.comfortable & {
			padding: 0.85rem 1.1rem;
			gap: 0.85rem;
		}

		.icon {
			flex-shrink: 0;
			display: flex;
			align-items: center;
			justify-content: center;
			width: 1.25rem;
			height: 1.25rem;
			color: var(--color-text-muted);

			:global(svg) {
				width: 100%;
				height: 100%;
			}
		}

		.content {
			flex: 1;
			min-width: 0;
			display: flex;
			flex-direction: column;
			gap: 0.125rem;
		}

		.title {
			font-size: 0.875rem;
			color: var(--color-text);
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;

			:global(mark) {
				background-color: light-dark(rgba(255, 200, 0, 0.35), rgba(255, 200, 0, 0.25));
				color: inherit;
				border-radius: 2px;
				padding: 0 1px;
			}
		}

		.description {
			font-size: 0.75rem;
			color: var(--color-text-muted);
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;

			.dense & {
				font-size: 0.7rem;
			}

			.comfortable & {
				font-size: 0.78rem;
			}
		}
	}

	/* Reduced motion: rows keep their color feedback but don't press/shift. */
	@media (prefers-reduced-motion: reduce) {
		.palette,
		.palette * {
			transition-property:
				color, background-color, border-color, opacity, box-shadow !important;
		}
		.palette *:active {
			translate: none !important;
			scale: none !important;
		}
	}
</style>
