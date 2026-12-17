<script lang="ts" module>
	// Steps go a character at a time as a reader counts them: an emoji, a flag or a
	// letter with its accent spans several UTF-16 units, and typing those one unit at a
	// time flashes a broken glyph or a different emoji on the way.
	const CHARACTERS = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

	/** The character at UTF-16 offset `index` of `text`: where it starts and ends. */
	function characterAt(text: string, index: number) {
		const { index: start, segment } = CHARACTERS.segment(text).containing(index)!;
		return { start, end: start + segment.length, character: segment };
	}

	/** How many UTF-16 units of whole characters `a` and `b` start with. */
	function findCommonPrefixLength(a: string, b: string): number {
		const left = CHARACTERS.segment(a)[Symbol.iterator]();
		const right = CHARACTERS.segment(b)[Symbol.iterator]();
		let length = 0;
		for (;;) {
			const x = left.next();
			const y = right.next();
			if (x.done || y.done || x.value.segment !== y.value.segment) return length;
			length += x.value.segment.length;
		}
	}
</script>

<script lang="ts">
	import { untrack } from 'svelte';

	const propId = $props.id();
	let {
		/** The text to type. A single string or array of strings to cycle through */
		text,

		/** Typing speed in milliseconds per character */
		speed = 50,

		/** Initial delay before typing starts (ms) */
		delay = 1000,

		/** Whether to loop through text array indefinitely */
		loop = false,

		/** Pause duration between cycling texts (ms) */
		pause_between = 2000,

		/** Cursor style: 'block', 'line', 'underscore', or false to hide */
		cursor = 'line' as 'block' | 'line' | 'underscore' | false,

		/** Whether the cursor blinks when idle */
		cursor_blink = true,

		/** Backspace speed in milliseconds per character */
		delete_speed = 30,

		/** Whether the animation is paused */
		paused = false,

		/** Element ID */
		id = propId,

		/** Additional CSS classes */
		class: class_name = '',

		/** Called when typing starts */
		onstart = undefined as (() => void) | undefined,

		/** Called when all text has been typed */
		oncomplete = undefined as (() => void) | undefined,

		/** Called when cycling loops back */
		onloop = undefined as ((detail: { index: number }) => void) | undefined,
	}: {
		text: string | string[];
		speed?: number;
		delay?: number;
		loop?: boolean;
		pause_between?: number;
		cursor?: 'block' | 'line' | 'underscore' | false;
		cursor_blink?: boolean;
		delete_speed?: number;
		paused?: boolean;
		id?: string;
		class?: string;
		onstart?: (() => void) | undefined;
		oncomplete?: (() => void) | undefined;
		onloop?: ((detail: { index: number }) => void) | undefined;
	} = $props();

	const texts = $derived(Array.isArray(text) ? text : [text]);
	const is_multi = $derived(texts.length > 1);
	const full_label = $derived(Array.isArray(text) ? text.join(', ') : text);

	let displayed = $state('');
	let is_typing = $state(false);
	let prefers_reduced_motion = $state(false);

	// Track all active timeouts so we can clean them up
	let active_timeouts: ReturnType<typeof setTimeout>[] = [];

	function safeTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
		const id = setTimeout(() => {
			active_timeouts = active_timeouts.filter((t) => t !== id);
			fn();
		}, ms);
		active_timeouts.push(id);
		return id;
	}

	function clearAllTimeouts() {
		for (const t of active_timeouts) {
			clearTimeout(t);
		}
		active_timeouts = [];
	}

	/** How long to wait before the next character: longer after a punctuation mark or a line
	 * break, so the pause comes once the mark is on screen, as a typist's would. */
	function getCharDelay(char: string, base_speed: number): number {
		let multiplier = 0.8 + Math.random() * 0.4;

		// Smart punctuation pauses
		if (char === '.' || char === '?' || char === '!') {
			multiplier *= 3;
		} else if (char === ',') {
			multiplier *= 1.8;
		} else if (char === ';' || char === ':') {
			multiplier *= 2;
		} else if (char === '\n') {
			multiplier *= 2;
		}

		// 5% chance of a micro-pause (2x speed)
		if (Math.random() < 0.05) {
			multiplier *= 2;
		}

		return base_speed * multiplier;
	}

	function typeText(target: string, from_index: number, onDone: () => void) {
		if (paused) {
			// When paused, wait and retry
			safeTimeout(() => typeText(target, from_index, onDone), 50);
			return;
		}

		if (from_index >= target.length) {
			onDone();
			return;
		}

		const { end } = characterAt(target, from_index);
		const previous = from_index > 0 ? characterAt(target, from_index - 1).character : '';
		const char_delay = getCharDelay(previous, speed);

		safeTimeout(() => {
			displayed = target.slice(0, end);
			typeText(target, end, onDone);
		}, char_delay);
	}

	function deleteText(to_length: number, onDone: () => void) {
		if (paused) {
			safeTimeout(() => deleteText(to_length, onDone), 50);
			return;
		}

		if (displayed.length <= to_length) {
			onDone();
			return;
		}

		const char_delay = delete_speed * (0.8 + Math.random() * 0.4);

		safeTimeout(() => {
			displayed = displayed.slice(0, characterAt(displayed, displayed.length - 1).start);
			deleteText(to_length, onDone);
		}, char_delay);
	}

	function runSequence(text_index: number) {
		const target = texts[text_index];
		if (!target && target !== '') return;

		is_typing = true;
		onstart?.();

		const common_prefix_len =
			displayed.length > 0 ? findCommonPrefixLength(displayed, target) : 0;

		function startTyping() {
			typeText(target, common_prefix_len, () => {
				is_typing = false;

				if (is_multi) {
					// Pause, then backspace, then type next
					safeTimeout(() => {
						const next_index = (text_index + 1) % texts.length;

						if (next_index === 0 && !loop) {
							oncomplete?.();
							return;
						}

						if (next_index === 0) {
							onloop?.({ index: next_index });
						}

						const next_target = texts[next_index];
						const next_common = findCommonPrefixLength(displayed, next_target);

						is_typing = true;
						deleteText(next_common, () => {
							runSequence(next_index);
						});
					}, pause_between);
				} else {
					// Single text: done
					oncomplete?.();
				}
			});
		}

		// If we need to delete down to common prefix first
		if (displayed.length > common_prefix_len) {
			deleteText(common_prefix_len, startTyping);
		} else {
			startTyping();
		}
	}

	/** Reduced motion: each text appears whole, and stays for `pause_between` before the next. */
	function swapTexts(text_index: number) {
		if (paused) {
			safeTimeout(() => swapTexts(text_index), 50);
			return;
		}
		displayed = texts[text_index] ?? '';
		onstart?.();
		if (texts.length < 2) {
			oncomplete?.();
			return;
		}
		safeTimeout(() => {
			const next_index = (text_index + 1) % texts.length;
			if (next_index === 0 && !loop) {
				oncomplete?.();
				return;
			}
			if (next_index === 0) onloop?.({ index: next_index });
			swapTexts(next_index);
		}, pause_between);
	}

	function startAnimation() {
		clearAllTimeouts();
		is_typing = false;

		if (prefers_reduced_motion) {
			// The first text shows at once. It still starts before it completes, so a
			// handler pairing the two isn't left waiting for a start.
			displayed = texts[0] ?? '';
			onstart?.();
			if (texts.length < 2) {
				oncomplete?.();
				return;
			}
			safeTimeout(() => swapTexts(1), pause_between);
			return;
		}

		// A new text backspaces to what it shares with the one on screen; the start
		// delay is for the first text only
		safeTimeout(() => runSequence(0), displayed ? 0 : delay);
	}

	// Detect prefers-reduced-motion
	$effect(() => {
		const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
		prefers_reduced_motion = mql.matches;

		function handleChange(e: MediaQueryListEvent) {
			prefers_reduced_motion = e.matches;
		}

		mql.addEventListener('change', handleChange);
		return () => mql.removeEventListener('change', handleChange);
	});

	// Start/restart animation when the text, the start delay or reduced motion
	// changes
	$effect(() => {
		// Subscribe to reactive dependencies
		const _texts = texts;
		const _reduced = prefers_reduced_motion;
		const _delay = delay;

		// Untracked: under reduced motion it calls `oncomplete` right here, and a
		// handler that reads state would otherwise make this effect rerun forever.
		untrack(startAnimation);

		return () => {
			clearAllTimeouts();
		};
	});
</script>

<span
	class={['typewriter', class_name].filter(Boolean).join(' ')}
	class:cursor-line={cursor === 'line'}
	class:cursor-block={cursor === 'block'}
	class:cursor-underscore={cursor === 'underscore'}
	class:cursor-blink={cursor_blink && !is_typing && cursor !== false}
	class:has-cursor={cursor !== false}
	class:is-typing={is_typing}
	{id}>
	<!-- The full text, read once; the letters being typed are hidden from
	     assistive tech so it doesn't hear every keystroke -->
	<span class="visually-hidden">{full_label}</span>
	<span class="text" aria-hidden="true">{displayed}</span>
</span>

<style>
	.typewriter {
		display: inline;
		position: relative;

		/* A line break in the text is a line break on screen */
		& > .text {
			white-space: pre-wrap;
		}

		&.has-cursor > .text {
			position: relative;
		}

		/* Line cursor — thin vertical bar */
		&.cursor-line > .text::after {
			content: '';
			display: inline-block;
			vertical-align: text-bottom;
			width: 2px;
			height: 1.1em;
			margin-left: 1px;
			background-color: currentColor;
		}

		/* Block cursor — filled rectangle */
		&.cursor-block > .text::after {
			content: '';
			display: inline-block;
			vertical-align: text-bottom;
			width: 0.6em;
			height: 1.1em;
			margin-left: 1px;
			background-color: currentColor;
		}

		/* Underscore cursor — horizontal line at bottom */
		&.cursor-underscore > .text::after {
			content: '';
			display: inline-block;
			vertical-align: baseline;
			width: 0.6em;
			height: 2px;
			margin-left: 1px;
			background-color: currentColor;
		}

		/* Blink animation — step-end for crisp on/off */
		&.cursor-blink > .text::after {
			animation: typewriter-blink 1s step-end infinite;
		}

		/* Stop blinking while typing */
		&.is-typing > .text::after {
			animation: none;
			opacity: 1;
		}
	}

	.visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	@keyframes typewriter-blink {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0;
		}
	}

	/* Reduced motion: no blinking */
	@media (prefers-reduced-motion: reduce) {
		.typewriter.cursor-blink > .text::after {
			animation: none;
			opacity: 1;
		}
	}
</style>
