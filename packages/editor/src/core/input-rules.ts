import {
	InputRule,
	inputRules,
	textblockTypeInputRule,
	undoInputRule,
	wrappingInputRule,
} from 'prosemirror-inputrules';
import type { MarkType, Schema } from 'prosemirror-model';
import { Plugin, type EditorState, type Transaction } from 'prosemirror-state';
import { canJoin, findWrapping } from 'prosemirror-transform';
import { isSafeURL } from '../render/url.js';
import { caretBelow } from './commands.js';

/**
 * Markdown-style typing shortcuts: `# ` headings, `- ` lists, `> ` quotes,
 * ``` code fences, `---` rules, and inline `**bold**` / `*italic*` /
 * `` `code` `` / `~~strike~~` marks.
 */
export function buildInputRules(schema: Schema, options: InputRuleOptions = {}): Plugin {
	return inputRules({ rules: baseInputRules(schema, options) });
}

export interface InputRuleOptions {
	/** The level `# ` sets. Default 2: h1 is the page title */
	first_heading_level?: 1 | 2;
	/** Normalizes or refuses (`null`) the href of a link made by typing */
	validate_link?: (href: string) => string | null;
}

const safeLink = (href: string): string | null => (isSafeURL(href) ? href : null);

/**
 * The same rules as a list, for an app that wants to extend, reorder or drop
 * them — `Editor`'s `input_rules` option is handed exactly this.
 *
 * The order is the semantics: `inputRules` runs the list in order and stops at
 * the first rule that fires, so a rule placed *before* one of these shadows it.
 * That is how an app with its own markdown dialect replaces a shortcut whose
 * meaning it disagrees with (`# ` producing a level-2 heading, say) without
 * giving up the dozen it agrees with.
 */
export function baseInputRules(
	schema: Schema,
	options: InputRuleOptions = {},
): InputRule[] {
	const rules: InputRule[] = [];
	const heading_offset = (options.first_heading_level ?? 2) - 1;

	if (schema.nodes.heading) {
		// `#` produces the biggest user-facing heading (document level 2 unless
		// the app says otherwise — level 1 / h1 is the page title)
		rules.push(
			textblockTypeInputRule(/^(#{1,5})\s$/, schema.nodes.heading, (match) => ({
				level: match[1].length + heading_offset,
			})),
		);
	}
	if (schema.nodes.blockquote) {
		rules.push(wrappingInputRule(/^\s*>\s$/, schema.nodes.blockquote));
	}
	if (schema.nodes.bullet_list) {
		rules.push(wrappingInputRule(/^\s*[-*+]\s$/, schema.nodes.bullet_list));
	}
	if (schema.nodes.ordered_list) {
		rules.push(
			wrappingInputRule(
				/^(\d{1,9})[.)]\s$/,
				schema.nodes.ordered_list,
				(match) => ({ start: Number(match[1]) }),
				(match, node) => node.childCount + node.attrs.start === Number(match[1]),
			),
		);
	}
	if (schema.nodes.todo_list) {
		const todo_list = schema.nodes.todo_list;
		const todo_item = schema.nodes.todo_item;
		// `wrappingInputRule` would put `checked` on the list, which has no
		// such attr — it belongs on the item the wrap creates
		rules.push(
			new InputRule(/^\s*\[([ xX]?)\]\s$/, (state, match, start, end) => {
				const checked = /[xX]/.test(match[1]);
				const tr = state.tr.delete(start, end);
				const range = tr.doc.resolve(start).blockRange();
				const wrapping = range && findWrapping(range, todo_list);
				if (!range || !wrapping) return null;
				tr.wrap(
					range,
					wrapping.map((wrap) =>
						wrap.type === todo_item
							? { type: todo_item, attrs: { ...wrap.attrs, checked } }
							: wrap,
					),
				);
				const before = tr.doc.resolve(start - 1).nodeBefore;
				if (before?.type === todo_list && canJoin(tr.doc, start - 1)) tr.join(start - 1);
				return tr;
			}),
		);
	}
	if (schema.nodes.code_block) {
		rules.push(
			textblockTypeInputRule(/^```(\S*)\s$/, schema.nodes.code_block, (match) => ({
				language: match[1] ?? '',
			})),
		);
	}
	if (schema.nodes.horizontal_rule) {
		const hr = schema.nodes.horizontal_rule;
		rules.push(
			new InputRule(/^(?:---|—-|___)$/, (state, _match, start, end) => {
				const $start = state.doc.resolve(start);
				const index = $start.index(-1);
				const line = $start.before();
				if (!$start.node(-1).canReplaceWith(index, index, hr)) {
					return state.tr.replaceRangeWith(start, end, hr.create());
				}
				const tr = state.tr.delete(start, end);
				if (!tr.doc.nodeAt(line)?.content.size) tr.delete(line, line + 2);
				tr.insert(line, hr.create());
				// Selecting the divider would let the next key typed replace it
				return caretBelow(tr, line + 1);
			}),
		);
	}

	if (schema.marks.bold) {
		// Separate rules per delimiter: `**snake_case**` must bold (underscores
		// allowed inside `**`), and mismatched pairs like `**text__` must not
		rules.push(
			markInputRule(/\*\*([^*]+)\*\*$/, schema.marks.bold),
			markInputRule(/(?<![\w_])__([^_]+)__$/, schema.marks.bold),
		);
	}
	if (schema.marks.italic) {
		rules.push(
			markInputRule(/(?<![*\w])\*([^*]+)\*$/, schema.marks.italic),
			markInputRule(/(?<![_\w])_([^_]+)_$/, schema.marks.italic),
		);
	}
	if (schema.marks.strike) {
		rules.push(markInputRule(/~~([^~]+)~~$/, schema.marks.strike));
	}
	if (schema.marks.code) {
		rules.push(markInputRule(/(?<!`)`([^`]+)`$/, schema.marks.code));
	}
	if (schema.marks.link) {
		const link = schema.marks.link;
		const validate = options.validate_link ?? safeLink;
		rules.push(
			// `[text](https://…)`, on the closing parenthesis
			new InputRule(
				/(?<![!\\[])\[([^[\]]+)\]\(([^()\s]+)\)$/,
				(state, match, start, end) => {
					const href = validate(match[2]);
					if (!href || !state.doc.resolve(start).parent.type.allowsMarkType(link))
						return null;
					const text_end = start + 1 + match[1].length;
					return state.tr
						.delete(text_end, end)
						.delete(start, start + 1)
						.addMark(start, start + match[1].length, link.create({ href }))
						.removeStoredMark(link);
				},
			),
			// A URL becomes a link when the word is finished
			new InputRule(
				/(?:^|[\s([{<"'\u201C\u2018])(https?:\/\/\S+)\s$/,
				(state, match, start, end) => {
					const tr = linkURLBefore(state, end, link, validate);
					return tr && tr.insertText(match[0].slice(-1), end).removeStoredMark(link);
				},
			),
		);
	}

	return rules;
}

/**
 * Marks the URL that ends at `end` as a link, or `null` when there is none to
 * mark. Punctuation after the URL belongs to the sentence, and so does a closing
 * bracket that the URL doesn't open.
 */
function linkURLBefore(
	state: EditorState,
	end: number,
	link: MarkType,
	validate: (href: string) => string | null,
): Transaction | null {
	const $end = state.doc.resolve(end);
	if (!$end.parent.isTextblock || !$end.parent.type.allowsMarkType(link)) return null;
	if ($end.marks().some((mark) => mark.type.name === 'code')) return null;
	const before = $end.parent.textBetween(0, $end.parentOffset, undefined, '\ufffc');
	const typed = /(?:^|[\s([{<"'\u201C\u2018])(https?:\/\/[^\s\ufffc]+)$/.exec(
		before,
	)?.[1];
	if (!typed) return null;
	let url = typed;
	for (;;) {
		const last = url[url.length - 1];
		const opens = { ')': '(', ']': '[', '}': '{' }[last];
		const trailing = opens
			? url.split(last).length > url.split(opens).length
			: /[.,;:!?>"'\u201D\u2019\u2026]/.test(last);
		if (!trailing) break;
		url = url.slice(0, -1);
	}
	const href = /^https?:\/\/[^/\s]/.test(url) ? validate(url) : null;
	const from = end - typed.length;
	const to = from + url.length;
	if (!href || state.doc.rangeHasMark(from, to, link)) return null;
	return state.tr.addMark(from, to, link.create({ href }));
}

/**
 * Links a URL typed at the end of a line when Enter ends the line. A plugin
 * rather than a rule, because typing rules only see characters.
 */
export function linkURLOnEnter(
	link: MarkType,
	validate: (href: string) => string | null = safeLink,
): Plugin {
	return new Plugin({
		props: {
			handleKeyDown(view, event) {
				if (event.key !== 'Enter' || view.composing || !view.state.selection.empty) {
					return false;
				}
				const tr = linkURLBefore(view.state, view.state.selection.from, link, validate);
				if (tr) view.dispatch(tr);
				// Enter itself is somebody else's
				return false;
			},
		},
	});
}

/**
 * Applies `mark` to the first capture group and deletes the delimiters.
 * The rule fires on the closing character.
 */
export function markInputRule(pattern: RegExp, mark: MarkType): InputRule {
	return new InputRule(pattern, (state, match, start, end) => {
		const [full, inner] = match;
		if (!inner) return null;
		// Don't apply inside code (mark or block)
		const $start = state.doc.resolve(start);
		if ($start.parent.type.spec.code) return null;
		if (state.schema.marks.code?.isInSet($start.marks())) return null;
		const innerStart = start + full.indexOf(inner);
		const innerEnd = innerStart + inner.length;
		let tr = state.tr;
		if (innerEnd < end) tr = tr.delete(innerEnd, end);
		if (innerStart > start) tr = tr.delete(start, innerStart);
		const mappedEnd = start + inner.length;
		tr = tr.addMark(start, mappedEnd, mark.create());
		// Typing continues without the mark
		return tr.removeStoredMark(mark);
	});
}

/**
 * Re-exported for custom block input rules, and for an app assembling its own
 * list through the `input_rules` option — so writing a dialect's rules needs no
 * direct dependency on `prosemirror-inputrules`.
 *
 * `undoInputRule` is here for the same reason and one more: it is what the
 * package's own `Backspace` binding is chained from, so an app testing that a
 * rule it wrote is undoable by one press needs the *real* command rather than a
 * stand-in that only resembles it.
 */
export {
	InputRule,
	inputRules,
	textblockTypeInputRule,
	undoInputRule,
	wrappingInputRule,
};
