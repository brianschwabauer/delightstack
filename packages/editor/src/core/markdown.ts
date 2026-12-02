import type { JSONContent } from '../types/index.js';
import { isSafeURL } from '../render/url.js';

/**
 * Minimal markdown → editor JSON parser for paste handling. Deliberately
 * small (no dependency): headings, lists (bullet/ordered/todo), quotes,
 * fenced code, rules, and inline bold/italic/code/strike/links. Anything it
 * doesn't understand degrades to plain paragraphs.
 */

/** Quick heuristic: does this plain text look like markdown? */
export function looksLikeMarkdown(text: string): boolean {
	return (
		/^(#{1,6}\s|\s*[-*+]\s|\s*\d+\.\s|>\s|```|---\s*$)/m.test(text) ||
		/\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|`[^`]+`/.test(text)
	);
}

export function parseMarkdown(text: string): JSONContent[] {
	const lines = text.replace(/\r\n?/g, '\n').split('\n');
	const blocks: JSONContent[] = [];
	let index = 0;

	while (index < lines.length) {
		const line = lines[index];

		if (!line.trim()) {
			index++;
			continue;
		}

		// Fenced code block
		const fence = line.match(/^```(\S*)\s*$/);
		if (fence) {
			const code: string[] = [];
			index++;
			while (index < lines.length && !/^```\s*$/.test(lines[index])) {
				code.push(lines[index]);
				index++;
			}
			index++; // closing fence
			blocks.push({
				type: 'code_block',
				attrs: { language: fence[1] ?? '' },
				content: code.length ? [{ type: 'text', text: code.join('\n') }] : undefined,
			});
			continue;
		}

		// Horizontal rule
		if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) {
			blocks.push({ type: 'horizontal_rule' });
			index++;
			continue;
		}

		// Heading
		const heading = line.match(/^(#{1,6})\s+(.*)$/);
		if (heading) {
			blocks.push({
				type: 'heading',
				// `#` maps to document level 2 — h1 is reserved for the page title
				attrs: { level: Math.min(heading[1].length + 1, 6) },
				content: parseInline(heading[2]),
			});
			index++;
			continue;
		}

		// Blockquote (consume consecutive `>` lines)
		if (/^>\s?/.test(line)) {
			const quoted: string[] = [];
			while (index < lines.length && /^>\s?/.test(lines[index])) {
				quoted.push(lines[index].replace(/^>\s?/, ''));
				index++;
			}
			blocks.push({ type: 'blockquote', content: parseMarkdown(quoted.join('\n')) });
			continue;
		}

		// Lists (consecutive items of the same flavor)
		const todo = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+/);
		const bullet = !todo && line.match(/^\s*[-*+]\s+/);
		const ordered = line.match(/^\s*(\d+)\.\s+/);
		if (todo || bullet || ordered) {
			const items: JSONContent[] = [];
			const start = ordered ? Number(ordered[1]) : 1;
			const flavor = todo ? 'todo' : ordered ? 'ordered' : 'bullet';
			const base = indentOf(line);
			while (index < lines.length) {
				const item = lines[index];
				// Lines indented under an item (by at least two columns, the
				// width of `- `) are that item's own blocks: a nested list, or a
				// continuation paragraph
				if (items.length && item.trim() && indentOf(item) >= base + 2) {
					const nested: string[] = [];
					while (
						index < lines.length &&
						lines[index].trim() &&
						indentOf(lines[index]) >= base + 2
					) {
						nested.push(lines[index]);
						index++;
					}
					const depth = Math.min(...nested.map(indentOf));
					const parent = items[items.length - 1];
					parent.content = [
						...(parent.content ?? []),
						...parseMarkdown(nested.map((text) => dedent(text, depth)).join('\n')),
					];
					continue;
				}
				const todoMatch = item.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/);
				const bulletMatch = item.match(/^\s*[-*+]\s+(.*)$/);
				const orderedMatch = item.match(/^\s*\d+\.\s+(.*)$/);
				if (flavor === 'todo' && todoMatch) {
					items.push({
						type: 'todo_item',
						attrs: { checked: /[xX]/.test(todoMatch[1]) },
						content: [{ type: 'paragraph', content: parseInline(todoMatch[2]) }],
					});
				} else if (flavor === 'bullet' && bulletMatch && !todoMatch) {
					items.push({
						type: 'list_item',
						content: [{ type: 'paragraph', content: parseInline(bulletMatch[1]) }],
					});
				} else if (flavor === 'ordered' && orderedMatch) {
					items.push({
						type: 'list_item',
						content: [{ type: 'paragraph', content: parseInline(orderedMatch[1]) }],
					});
				} else {
					break;
				}
				index++;
			}
			blocks.push(
				flavor === 'todo'
					? { type: 'todo_list', content: items }
					: flavor === 'ordered'
						? { type: 'ordered_list', attrs: { start }, content: items }
						: { type: 'bullet_list', content: items },
			);
			continue;
		}

		// Paragraph: consume until a blank line or a block marker
		const paragraph: string[] = [line];
		index++;
		while (
			index < lines.length &&
			lines[index].trim() &&
			!/^(#{1,6}\s|\s*[-*+]\s|\s*\d+\.\s|>\s?|```|\s*---+\s*$)/.test(lines[index])
		) {
			paragraph.push(lines[index]);
			index++;
		}
		blocks.push({ type: 'paragraph', content: parseInline(paragraph.join(' ')) });
	}

	return blocks;
}

/** Leading whitespace width, a tab counting as four columns. */
function indentOf(line: string): number {
	return (line.match(/^\s*/)?.[0] ?? '').replace(/\t/g, '    ').length;
}

/** Removes `columns` of leading whitespace. */
function dedent(line: string, columns: number): string {
	return line.replace(/^\s*/, (lead) =>
		' '.repeat(Math.max(0, lead.replace(/\t/g, '    ').length - columns)),
	);
}

interface InlineToken {
	pattern: RegExp;
	marks: (match: RegExpMatchArray) => { type: string; attrs?: Record<string, unknown> }[];
	text: (match: RegExpMatchArray) => string;
	/** The body is literal text: no marks are parsed inside it */
	literal?: boolean;
}

const INLINE_TOKENS: InlineToken[] = [
	{
		pattern: /\[([^\]]+)\]\(([^)\s]+)\)/,
		// A rejected href keeps the link text as plain text
		marks: (match) =>
			isSafeURL(match[2])
				? [{ type: 'link', attrs: { href: match[2], target: null } }]
				: [],
		text: (match) => match[1],
	},
	{
		// Non-greedy body so nested single-char marks (like _italic_) survive
		pattern: /\*\*(.+?)\*\*/,
		marks: () => [{ type: 'bold' }],
		text: (match) => match[1],
	},
	{
		// Underscores only delimit at a word boundary: `snake__case__name`
		// and `snake_case_words` are identifiers, not emphasis
		pattern: /(?<![\p{L}\p{N}_])__(.+?)__(?![\p{L}\p{N}_])/u,
		marks: () => [{ type: 'bold' }],
		text: (match) => match[1],
	},
	{
		pattern: /\*([^*_]+)\*/,
		marks: () => [{ type: 'italic' }],
		text: (match) => match[1],
	},
	{
		pattern: /(?<![\p{L}\p{N}_])_([^*_]+)_(?![\p{L}\p{N}_])/u,
		marks: () => [{ type: 'italic' }],
		text: (match) => match[1],
	},
	{
		pattern: /~~([^~]+)~~/,
		marks: () => [{ type: 'strike' }],
		text: (match) => match[1],
	},
	{
		pattern: /`([^`]+)`/,
		marks: () => [{ type: 'code' }],
		text: (match) => match[1],
		literal: true,
	},
];

export function parseInline(text: string): JSONContent[] | undefined {
	if (!text) return undefined;
	const nodes: JSONContent[] = [];
	let remaining = text;

	while (remaining) {
		// Find the earliest token match
		let earliest: { token: InlineToken; match: RegExpMatchArray; index: number } | null =
			null;
		for (const token of INLINE_TOKENS) {
			const match = remaining.match(token.pattern);
			if (match?.index === undefined) continue;
			if (!earliest || match.index < earliest.index) {
				earliest = { token, match, index: match.index };
			}
		}
		if (!earliest) {
			nodes.push({ type: 'text', text: remaining });
			break;
		}
		if (earliest.index > 0) {
			nodes.push({ type: 'text', text: remaining.slice(0, earliest.index) });
		}
		// Parse nested marks inside the token text (e.g. bold containing italic)
		const innerText = earliest.token.text(earliest.match);
		const marks = earliest.token.marks(earliest.match);
		const inner = earliest.token.literal
			? [{ type: 'text', text: innerText }]
			: (parseInline(innerText) ?? []);
		for (const node of inner) {
			// The schema's `code` mark excludes every other mark, so code
			// nested inside bold/italic/a link stays code only
			const is_code = node.marks?.some((mark) => mark.type === 'code');
			nodes.push(is_code ? node : { ...node, marks: [...(node.marks ?? []), ...marks] });
		}
		remaining = remaining.slice(earliest.index + earliest.match[0].length);
	}

	return nodes.length ? nodes : undefined;
}
