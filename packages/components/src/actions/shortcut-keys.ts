/**
 * What a shortcut's key prints on its keycap, for `Shortcut` (the keycaps that
 * `ContextMenu` and `CommandPalette` draw), and matching a shortcut string such as
 * `'mod+k'` against a keydown (CommandPalette's `shortcut` prop).
 *
 * Pure: the platform comes in as an argument, so it can be tested on both.
 */

/** One key as its cap shows it */
export interface ShortcutKeyCap {
	/** What is printed on the cap: a glyph (⇧), a short word (Ctrl) or the key as given */
	text: string;
	/** The key's spelled-out name when the cap shows a glyph (⇧ → "Shift"), for a tooltip
	 * and assistive tech; undefined when the text already says it */
	name: string | undefined;
}

/** Key names (lower case) → what the cap prints on Apple platforms and elsewhere */
const KEYS: Record<string, { apple: string; other: string }> = {
	shift: { apple: '⇧', other: '⇧' },
	'⇧': { apple: '⇧', other: '⇧' },
	mod: { apple: '⌘', other: 'Ctrl' },
	cmd: { apple: '⌘', other: '⌘' },
	command: { apple: '⌘', other: '⌘' },
	meta: { apple: '⌘', other: '⌘' },
	'⌘': { apple: '⌘', other: '⌘' },
	ctrl: { apple: '⌃', other: 'Ctrl' },
	control: { apple: '⌃', other: 'Ctrl' },
	alt: { apple: '⌥', other: 'Alt' },
	option: { apple: '⌥', other: 'Alt' },
	'⌥': { apple: '⌥', other: 'Alt' },
	enter: { apple: '↵', other: '↵' },
	return: { apple: '↵', other: '↵' },
	backspace: { apple: '⌫', other: '⌫' },
	'⌫': { apple: '⌫', other: '⌫' },
	delete: { apple: 'Del', other: 'Del' },
	del: { apple: 'Del', other: 'Del' },
	tab: { apple: '⇥', other: '⇥' },
	escape: { apple: 'Esc', other: 'Esc' },
	esc: { apple: 'Esc', other: 'Esc' },
	arrowup: { apple: '↑', other: '↑' },
	up: { apple: '↑', other: '↑' },
	arrowdown: { apple: '↓', other: '↓' },
	down: { apple: '↓', other: '↓' },
	arrowleft: { apple: '←', other: '←' },
	left: { apple: '←', other: '←' },
	arrowright: { apple: '→', other: '→' },
	right: { apple: '→', other: '→' },
	space: { apple: 'Space', other: 'Space' },
};

/** Glyphs → the name a tooltip and assistive tech read instead */
const GLYPH_NAMES: Record<string, string> = {
	'⇧': 'Shift',
	'⌘': 'Command',
	'⌃': 'Control',
	'⌥': 'Option',
	'↵': 'Enter',
	'⌫': 'Backspace',
	'⇥': 'Tab',
	'↑': 'Up Arrow',
	'↓': 'Down Arrow',
	'←': 'Left Arrow',
	'→': 'Right Arrow',
};

/**
 * What one shortcut key prints on its cap. Key names match case-insensitively; `Mod`
 * is the platform's main modifier (⌘ on Apple, Ctrl elsewhere). A key the table doesn't
 * know is printed as given, a single letter in upper case.
 * @example shortcutKeyCap('Shift', false) // { text: '⇧', name: 'Shift' }
 * @example shortcutKeyCap('Mod', false) // { text: 'Ctrl', name: undefined }
 */
export function shortcutKeyCap(key: string, apple: boolean): ShortcutKeyCap {
	const known = KEYS[key.toLowerCase()];
	const text = known
		? apple
			? known.apple
			: known.other
		: [...key].length === 1
			? key.toUpperCase()
			: key;
	return { text, name: GLYPH_NAMES[text] };
}

/** A keyboard shortcut like `'mod+k'`, split into its key and modifiers */
export interface ParsedShortcut {
	/** The key itself, lower case (`k`, `escape`, `/`) */
	key: string;
	/** `mod`: Ctrl or ⌘, whichever is held */
	mod: boolean;
	ctrl: boolean;
	meta: boolean;
	alt: boolean;
	shift: boolean;
}

const MODIFIERS: Record<string, keyof Omit<ParsedShortcut, 'key'>> = {
	mod: 'mod',
	ctrl: 'ctrl',
	control: 'ctrl',
	meta: 'meta',
	cmd: 'meta',
	command: 'meta',
	alt: 'alt',
	option: 'alt',
	shift: 'shift',
};

/**
 * Split a shortcut string into its key and modifiers. Parts are joined by `+` and
 * match case-insensitively, using the same names as the keycaps (`Mod`, `Ctrl`, `Cmd`,
 * `Alt`, `Option`, `Shift`); the last part that isn't a modifier is the key. Returns
 * undefined when there is no key.
 * @example parseShortcut('mod+k') // { key: 'k', mod: true, ctrl: false, … }
 */
export function parseShortcut(shortcut: string): ParsedShortcut | undefined {
	const parsed: ParsedShortcut = {
		key: '',
		mod: false,
		ctrl: false,
		meta: false,
		alt: false,
		shift: false,
	};
	// A trailing '+' is the plus key itself ('mod++')
	const parts = shortcut.endsWith('++')
		? [...shortcut.slice(0, -2).split('+'), '+']
		: shortcut.split('+');
	for (const part of parts) {
		const name = part.trim().toLowerCase();
		if (!name) continue;
		const modifier = MODIFIERS[name];
		if (modifier) parsed[modifier] = true;
		else parsed.key = name;
	}
	return parsed.key ? parsed : undefined;
}

/** The parts of a keyboard event a shortcut is matched against */
export type ShortcutEvent = Pick<
	KeyboardEvent,
	'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'
>;

/**
 * Whether a keydown matches a parsed shortcut. Modifiers must match exactly, except
 * that `mod` takes either Ctrl or ⌘. Letters and digits also match by physical key, so
 * Alt/Option (which changes `event.key` on Apple keyboards) still matches.
 */
export function matchesShortcut(event: ShortcutEvent, shortcut: ParsedShortcut) {
	if (event.altKey !== shortcut.alt || event.shiftKey !== shortcut.shift) return false;
	if (shortcut.mod) {
		if (!event.ctrlKey && !event.metaKey) return false;
		if (shortcut.ctrl && !event.ctrlKey) return false;
		if (shortcut.meta && !event.metaKey) return false;
	} else if (event.ctrlKey !== shortcut.ctrl || event.metaKey !== shortcut.meta) {
		return false;
	}
	if (event.key?.toLowerCase() === shortcut.key) return true;
	const code = /^[a-z]$/.test(shortcut.key)
		? `Key${shortcut.key.toUpperCase()}`
		: /^[0-9]$/.test(shortcut.key)
			? `Digit${shortcut.key}`
			: undefined;
	return code !== undefined && event.code === code;
}
