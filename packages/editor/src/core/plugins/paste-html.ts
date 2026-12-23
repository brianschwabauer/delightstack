/**
 * Rewrites pasted HTML into the plain structure a schema parser reads: real
 * lists, real to-dos, one `<pre>` per code block, one line of text per table
 * cell. Word, Google Docs, GitHub, ChatGPT and code editors each spell those
 * their own way, and none of them is what a `parseDOM` rule matches.
 */

export interface CleanHTMLOptions {
	/** The schema's table cells hold text only, so blocks in a cell are joined. */
	inline_cells?: boolean;
}

/** Never content, whatever is inside. */
const JUNK = [
	'style, script, noscript, template, xml, meta, link, title, svg, nav',
	'select, textarea, clipboard-copy, [hidden]',
	// What a page draws beside its text: copy bars, line numbers, edit links
	'.line-number, .line-numbers-rows, .lineno, .linenos, .mw-editsection, .zeroclipboard-container',
].join(', ');

const BLOCKS =
	'address, article, aside, blockquote, center, dd, details, dialog, div, dl, dt, fieldset, figure, footer, form, h1, h2, h3, h4, h5, h6, header, hr, li, main, ol, p, pre, section, table, ul';
const BLOCK_TAGS = new Set(
	`${BLOCKS}, tr, td, th, tbody, thead, tfoot`.toUpperCase().split(', '),
);
/** An element with one of these in it is not empty. */
const MEDIA = 'img, video, audio, iframe, hr, table, input, math, object, embed';
/** A custom block says what it is in an attribute, and may hold no text at all. */
const MARKER_ATTR = /^data-(?!block-id$)/;

const MONOSPACE = /\bmono|consolas|courier|menlo|monaco|fira code|cascadia|source code/i;

/**
 * Pasted HTML, rewritten. A clipboard ProseMirror itself wrote (`data-pm-slice`)
 * keeps its exact nesting, which its slice depths count on; only its cells and
 * to-dos are read into this schema's spelling.
 */
export function cleanPastedHTML(html: string, options: CleanHTMLOptions = {}): string {
	// Part of a table with nothing around it: an HTML parser would keep only its text
	const start = html.replace(/<!--[\s\S]*?-->|<\/?(meta|html|body|head)[^>]*>|\s+/gi, '');
	if (/^<(td|th|tr|tbody|thead)\b/i.test(start) || typeof DOMParser === 'undefined') {
		return html;
	}
	const { body } = new DOMParser().parseFromString(html, 'text/html');
	if (body.querySelector('[data-pm-slice]')) {
		markTodos(body);
		if (options.inline_cells) for (const table of all(body, 'table')) flattenCells(table);
		return body.innerHTML;
	}

	dropJunk(body);
	unwrapDocumentWrappers(body);
	buildWordLists(body);
	tidyCode(body);
	mergeWordOnlineLists(body);
	nestStrayLists(body);
	markTodos(body);
	for (const element of all(body, 'button, input')) {
		if (element.closest('h1, h2, h3, h4, h5, h6, summary')) unwrap(element);
		else element.remove();
	}
	tidyLinks(body);
	tidyTables(body, options);
	tidyWhitespace(body);
	return body.innerHTML;
}

function all(root: ParentNode, selector: string): HTMLElement[] {
	return Array.from(root.querySelectorAll<HTMLElement>(selector));
}

function styleOf(element: Element): string {
	return element.getAttribute('style') ?? '';
}

function textOf(node: Node): string {
	return (node.textContent ?? '').replace(/\u00a0/g, ' ').trim();
}

function unwrap(element: Element): void {
	element.replaceWith(...Array.from(element.childNodes));
}

/** The same children under another tag. */
function renamed(element: Element, tag: string): HTMLElement {
	const next = element.ownerDocument.createElement(tag);
	for (const { name, value } of Array.from(element.attributes))
		next.setAttribute(name, value);
	next.append(...Array.from(element.childNodes));
	element.replaceWith(next);
	return next;
}

function dropJunk(body: HTMLElement): void {
	const comments = body.ownerDocument.createTreeWalker(body, 128 /* SHOW_COMMENT */);
	const found: Node[] = [];
	while (comments.nextNode()) found.push(comments.currentNode);
	for (const comment of found) comment.parentNode?.removeChild(comment);
	for (const element of all(body, JUNK)) element.remove();
	for (const element of all(body, '[aria-hidden="true"]')) element.remove();
	for (const element of all(body, '[style]')) {
		if (/display:\s*none|visibility:\s*hidden/i.test(styleOf(element))) element.remove();
	}
	for (const image of all(body, 'img')) {
		// An emoji drawn as a picture is still a character
		const alt = image.getAttribute('alt') ?? '';
		if (/^\p{Extended_Pictographic}/u.test(alt)) image.replaceWith(alt);
		else if (/^[01](px)?$/.test(image.getAttribute('width') ?? '')) image.remove();
	}
}

/** What Word and Google Docs put around content without meaning anything by it. */
function unwrapDocumentWrappers(body: HTMLElement): void {
	for (const element of all(body, 'b[id^="docs-internal-guid"]')) unwrap(element);
	for (const element of all(body, '*')) {
		if (element.tagName.includes(':')) unwrap(element);
		else if (/^MsoTitle$/i.test(element.className)) renamed(element, 'h1');
	}
}

/* -------------------------------------------------------------------------- */
/* Lists                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Desktop Word writes a list as paragraphs, each with its level in the
 * `mso-list` style and its bullet or number as text marked `mso-list:Ignore`.
 */
function buildWordLists(body: HTMLElement): void {
	const LEVEL = /mso-list:[^;"]*\blevel(\d+)/i;
	const { ownerDocument } = body;
	let open: { list: HTMLElement; level: number }[] = [];
	let last: Element | null = null;
	for (const line of all(body, '[style*="mso-list"]')) {
		const level = Number(LEVEL.exec(styleOf(line))?.[1]);
		const marker = all(line, 'span').find((span) =>
			/mso-list:\s*ignore/i.test(styleOf(span)),
		);
		const symbol = marker ? textOf(marker) : '';
		marker?.remove();
		// A numbered heading is still a heading
		if (!level || !/^(P|DIV)$/.test(line.tagName)) continue;
		const number = /^\(?([0-9]+|[a-z]+)[.)]$/i.exec(symbol);
		const tag = number ? 'ol' : 'ul';

		if (!last || line.previousElementSibling !== last) open = [];
		while (open.length && open[open.length - 1].level > level) open.pop();
		let current = open[open.length - 1];
		if (current?.level === level && current.list.tagName !== tag.toUpperCase()) {
			open.pop();
			current = open[open.length - 1];
		}
		if (current?.level !== level) {
			const list = ownerDocument.createElement(tag);
			if (number && Number(number[1]) > 1) list.setAttribute('start', number[1]);
			const parent_item = current?.list.lastElementChild;
			if (parent_item) parent_item.append(list);
			else line.before(list);
			current = { list, level };
			open.push(current);
		}
		const item = ownerDocument.createElement('li');
		const paragraph = ownerDocument.createElement('p');
		paragraph.append(...Array.from(line.childNodes));
		item.append(paragraph);
		current.list.append(item);
		last = open[0].list;
		line.remove();
	}
}

/** Word for the web wraps every item in a list of its own, level in an attribute. */
function mergeWordOnlineLists(body: HTMLElement): void {
	for (const wrapper of all(body, '.ListContainerWrapper')) unwrap(wrapper);
	let previous: HTMLElement | null = null;
	for (const list of all(body, 'ul, ol')) {
		const item = list.firstElementChild;
		const level = Number(item?.getAttribute('data-aria-level'));
		if (!level || list.children.length !== 1) continue;
		if (previous && list.previousElementSibling === previous) {
			let target: HTMLElement = previous;
			for (let depth = 1; depth < level; depth += 1) {
				const parent: Element | null = target.lastElementChild;
				const nested = parent?.lastElementChild;
				if (nested && /^[UO]L$/.test(nested.tagName)) target = nested as HTMLElement;
				else {
					parent?.append(list);
					target = list;
					break;
				}
			}
			if (target === list) continue;
			if (target.tagName === list.tagName) {
				target.append(...Array.from(list.children));
				list.remove();
				continue;
			}
		}
		previous = list;
	}
}

/** A list written straight inside a list belongs to the item before it. */
function nestStrayLists(body: HTMLElement): void {
	for (const list of all(body, 'ul > ul, ul > ol, ol > ul, ol > ol')) {
		const item = list.previousElementSibling;
		if (item?.tagName === 'LI') item.append(list);
	}
}

/** Whether an item is a to-do, and ticked: `null` when it is an ordinary one. */
function todoState(item: HTMLElement): boolean | null {
	const own = item.getAttribute('data-todo');
	if (own) return own === 'checked';
	if (item.getAttribute('role') === 'checkbox') {
		return item.getAttribute('aria-checked') === 'true';
	}
	if (item.getAttribute('data-type') === 'taskItem') {
		return item.getAttribute('data-checked') === 'true';
	}
	const box = item.querySelector('input[type="checkbox"]');
	if (box && box.closest('li') === item && textBefore(item, box) === '') {
		return box.hasAttribute('checked');
	}
	const written = /^\s*\[([ xX])\]\s/.exec(item.textContent ?? '');
	if (!written) return null;
	const walker = item.ownerDocument.createTreeWalker(item, 4 /* SHOW_TEXT */);
	while (walker.nextNode()) {
		const text = walker.currentNode as Text;
		if (!text.data.trim()) continue;
		// The marker split over two elements is not one somebody typed
		if (!/^\s*\[[ xX]\]\s/.test(text.data)) return null;
		text.data = text.data.replace(/^\s*\[[ xX]\]\s+/, '');
		break;
	}
	return written[1] !== ' ';
}

function textBefore(root: Element, node: Node): string {
	const range = root.ownerDocument.createRange();
	range.setStart(root, 0);
	range.setEndBefore(node);
	return range.toString().trim();
}

/** Every checklist, in the spelling the base schema's `todo_list` reads. */
function markTodos(body: HTMLElement): void {
	for (const list of all(body, 'ul, ol')) {
		const items = Array.from(list.children).filter(
			(child): child is HTMLElement => child.tagName === 'LI',
		);
		const states = items.map(todoState);
		if (states.every((state) => state === null)) continue;
		items.forEach((item, index) => {
			const checked = states[index];
			if (checked === null) return;
			item.setAttribute('data-todo', checked ? 'checked' : 'unchecked');
			for (const box of all(item, 'input[type="checkbox"], img, label')) {
				if (box.closest('li') !== item) continue;
				if (box.tagName === 'INPUT') box.remove();
				else if (box.tagName === 'LABEL') unwrap(box);
				// Google Docs draws the box as a picture
				else if (/^(un)?checked$/i.test(box.getAttribute('alt') ?? '')) box.remove();
			}
		});
		// Items of the other kind end the list: neither list can hold both
		let run: HTMLElement | null = null;
		let run_is_todo: boolean | null = null;
		for (const [index, item] of items.entries()) {
			const is_todo = states[index] !== null;
			if (run === null || run_is_todo !== is_todo) {
				run = body.ownerDocument.createElement(is_todo ? 'ul' : list.tagName);
				if (is_todo) run.setAttribute('data-todo-list', 'true');
				const id = index === 0 && list.getAttribute('data-block-id');
				if (id) run.setAttribute('data-block-id', id);
				const slice = index === 0 && list.getAttribute('data-pm-slice');
				if (slice) run.setAttribute('data-pm-slice', slice);
				list.before(run);
				run_is_todo = is_todo;
			}
			run.append(item);
		}
		list.remove();
	}
}

/* -------------------------------------------------------------------------- */
/* Code                                                                       */
/* -------------------------------------------------------------------------- */

const LANGUAGE_CLASSES = [
	/(?:^|\s)(?:language|lang)-([\w+#-]+)/,
	/(?:^|\s)highlight-(?:source|text)-([\w+#-]+)/,
	/(?:^|\s)brush:\s*([\w+#-]+)/,
];

/** The language a block names, on itself, its `code` or the box around it. */
function languageOf(pre: Element): string {
	const places = [pre.querySelector('code'), pre, pre.parentElement];
	for (const place of places) {
		if (!place || place.tagName === 'BODY') continue;
		for (const pattern of LANGUAGE_CLASSES) {
			const found = pattern.exec(place.className)?.[1];
			if (found) return found.replace(/^html-basic$/, 'html');
		}
		const named =
			place.getAttribute('data-language') ?? place.getAttribute('data-lang') ?? '';
		if (named) return named;
	}
	return '';
}

/** Code as text, with a newline wherever the page drew one. */
function codeText(node: Node): string {
	let out = '';
	for (const child of Array.from(node.childNodes)) {
		if (child.nodeType === 3) out += child.nodeValue ?? '';
		if (child.nodeType !== 1) continue;
		const element = child as HTMLElement;
		if (element.tagName === 'BR') out += '\n';
		else if (element.tagName === 'BUTTON') continue;
		else if (/user-select:\s*none/i.test(styleOf(element))) continue;
		else {
			const is_line =
				BLOCK_TAGS.has(element.tagName) || /display:\s*block/i.test(styleOf(element));
			if (is_line && out && !out.endsWith('\n')) out += '\n';
			out += codeText(element);
			if (is_line && !out.endsWith('\n')) out += '\n';
		}
	}
	return out;
}

/** Every code block becomes `<pre><code class="language-…">text</code></pre>`. */
function tidyCode(body: HTMLElement): void {
	const make = (from: HTMLElement, text: string, language: string) => {
		const pre = body.ownerDocument.createElement('pre');
		const code = pre.appendChild(body.ownerDocument.createElement('code'));
		if (language) code.className = `language-${language}`;
		code.textContent = text.replace(/\u00a0/g, ' ').replace(/^\n+|\s+$/g, '');
		for (const { name, value } of Array.from(from.attributes)) {
			if (name.startsWith('data-') && name !== 'data-language')
				pre.setAttribute(name, value);
		}
		from.replaceWith(pre);
	};
	for (const pre of all(body, 'pre')) {
		if (!pre.isConnected || pre.parentElement?.closest('pre')) continue;
		const codes = all(pre, 'code');
		// The rest of the box is a header: the language's name, a copy button
		const text = codes.length
			? codes.map((code) => codeText(code).replace(/\n$/, '')).join('\n')
			: codeText(pre);
		make(pre, text, languageOf(pre));
	}
	for (const box of all(body, 'div[style]')) {
		if (!box.isConnected || box.closest('pre')) continue;
		// VS Code and its relatives: one styled box, a `div` for each line
		const style = styleOf(box);
		if (!/white-space:\s*pre\b/i.test(style) || !MONOSPACE.test(style)) continue;
		const text = codeText(box).replace(/\n$/, '');
		// Part of one line is words, not a block
		if (text.includes('\n')) make(box, text, '');
		else box.replaceWith(text);
	}
	// A block-level `code` on its own holding several lines
	for (const code of all(body, 'code')) {
		if (code.closest('pre') || !codeText(code).trim().includes('\n')) continue;
		if (code.parentElement && textOf(code.parentElement) === textOf(code)) {
			make(code, codeText(code), languageOf(code));
		}
	}
}

/* -------------------------------------------------------------------------- */
/* Tables                                                                     */
/* -------------------------------------------------------------------------- */

function rowsOf(table: Element): HTMLTableRowElement[] {
	return all(table, 'tr').filter(
		(row): row is HTMLTableRowElement => row.closest('table') === table,
	);
}

/** Blocks inside a cell become lines of it. */
function flattenCells(table: Element): void {
	for (const row of rowsOf(table)) {
		for (const cell of Array.from(row.children) as HTMLElement[]) {
			// Google Docs aligns the paragraph rather than the cell
			const aligned = all(cell, '[style*="text-align"], [align]')[0];
			const align =
				aligned &&
				(/text-align:\s*(\w+)/i.exec(styleOf(aligned))?.[1] ??
					aligned.getAttribute('align'));
			if (align && !cell.style.textAlign && !cell.hasAttribute('align')) {
				cell.style.textAlign = align;
			}
			for (const block of all(cell, BLOCKS).reverse()) {
				const line_break = () => cell.ownerDocument.createElement('br');
				const before = block.previousSibling;
				if (
					before &&
					!isBreak(before) &&
					!BLOCK_TAGS.has(before.nodeName) &&
					textOf(before)
				) {
					block.before(line_break());
				}
				if (textOrMedia(block) && !(block.lastChild && isBreak(block.lastChild))) {
					block.append(line_break());
				}
				unwrap(block);
			}
			while (
				cell.lastChild &&
				(isBreak(cell.lastChild) || !textOrMedia(cell.lastChild))
			) {
				cell.lastChild.remove();
			}
		}
	}
}

function isBreak(node: Node): boolean {
	return node.nodeName === 'BR';
}

function textOrMedia(node: Node): boolean {
	if (textOf(node)) return true;
	if (node.nodeType !== 1) return false;
	const element = node as Element;
	return element.matches(MEDIA) || !!element.querySelector(MEDIA) || hasMarker(element);
}

/** A merged cell becomes itself and the empty ones it covered. */
function expandSpans(rows: HTMLTableRowElement[]): void {
	const waiting: number[] = [];
	for (const row of rows) {
		let column = 0;
		const blank = () => row.ownerDocument.createElement('td');
		for (const cell of Array.from(row.children)) {
			while (waiting[column] > 0) {
				waiting[column] -= 1;
				column += 1;
				cell.before(blank());
			}
			const across = Math.min(Number(cell.getAttribute('colspan')) || 1, 100);
			const down = Math.min(Number(cell.getAttribute('rowspan')) || 1, 1000);
			cell.removeAttribute('colspan');
			cell.removeAttribute('rowspan');
			for (let step = 0; step < across; step += 1) {
				waiting[column] = down - 1;
				column += 1;
				if (step > 0) cell.after(blank());
			}
		}
		for (; column < waiting.length; column += 1) {
			if (!(waiting[column] > 0)) continue;
			waiting[column] -= 1;
			row.append(blank());
		}
	}
	const width = Math.max(0, ...rows.map((row) => row.children.length));
	for (const row of rows) {
		while (row.children.length < width) row.append(row.ownerDocument.createElement('td'));
	}
}

function tidyTables(body: HTMLElement, options: CleanHTMLOptions): void {
	for (const table of all(body, 'table')) {
		if (!table.isConnected) continue;
		const rows = rowsOf(table).filter((row) => row.children.length);
		const cells = rows.flatMap((row) => Array.from(row.children) as HTMLElement[]);
		// A table around a table, or around one thing, was only there for layout
		if (cells.length <= 1 || table.querySelector('table')) {
			table.replaceWith(
				...cells.map((cell) => {
					const box = body.ownerDocument.createElement('div');
					box.append(...Array.from(cell.childNodes));
					return box;
				}),
			);
			continue;
		}
		const caption = table.querySelector('caption');
		if (caption) {
			table.before(renamed(caption, 'p'));
		}
		if (!options.inline_cells) continue;
		flattenCells(table);
		expandSpans(rows);
		rows.forEach((row, index) => {
			for (const cell of Array.from(row.children)) {
				const tag = index === 0 ? 'th' : 'td';
				if (cell.tagName !== tag.toUpperCase()) renamed(cell, tag);
			}
		});
	}
}

/* -------------------------------------------------------------------------- */
/* Text                                                                       */
/* -------------------------------------------------------------------------- */

function tidyLinks(body: HTMLElement): void {
	for (const link of all(body, 'a')) {
		// The `#` beside a heading is a handle for the page it came from
		if (link.closest('h1, h2, h3, h4, h5, h6') && /^[#¶§🔗\s]*$/u.test(textOf(link))) {
			if (!link.querySelector('img')) link.remove();
			continue;
		}
		// Underlined because it is a link, which the link already says
		for (const element of [link, ...all(link, '[style]')]) {
			element.style.removeProperty('text-decoration');
			element.style.removeProperty('text-decoration-line');
		}
		for (const underline of all(link, 'u')) unwrap(underline);
		const around = link.parentElement;
		if (around?.tagName === 'U' && textOf(around) === textOf(link)) unwrap(around);
	}
}

function hasMarker(element: Element): boolean {
	return Array.from(element.attributes).some(({ name }) => MARKER_ATTR.test(name));
}

function tidyWhitespace(body: HTMLElement): void {
	const walker = body.ownerDocument.createTreeWalker(body, 4 /* SHOW_TEXT */);
	while (walker.nextNode()) {
		const text = walker.currentNode as Text;
		if (!text.data.includes('\u00a0') || text.parentElement?.closest('pre')) continue;
		text.data = text.data.replace(/\u00a0(?=\s|$)/g, ' ').replace(/(^|\s)\u00a0/g, '$1 ');
	}
	if (!Array.from(body.children).some((child) => BLOCK_TAGS.has(child.tagName))) {
		const lines = body.ownerDocument.createElement('div');
		lines.append(...Array.from(body.childNodes));
		body.append(lines);
		splitAtBlankLines(lines);
		if (lines.isConnected) unwrap(lines);
	}
	for (const paragraph of all(body, 'p, div')) splitAtBlankLines(paragraph);
	for (const line_break of all(body, 'br')) {
		const beside = [line_break.previousElementSibling, line_break.nextElementSibling];
		const parent = line_break.parentElement;
		const between_blocks =
			beside.some((element) => element && BLOCK_TAGS.has(element.tagName)) &&
			parent !== null &&
			!/^(TD|TH)$/.test(parent.tagName);
		if (between_blocks) line_break.remove();
	}
	// Innermost first, so a box holding only empty lines goes too
	for (const element of all(
		body,
		'p, div, section, article, span, h1, h2, h3, h4, h5, h6',
	).reverse()) {
		if (!element.childNodes.length && element.tagName === 'SPAN') element.remove();
		else if (
			element.tagName !== 'SPAN' &&
			!textOrMedia(element) &&
			!holdsMarker(element)
		) {
			element.remove();
		}
	}
}

function holdsMarker(element: Element): boolean {
	return hasMarker(element) || all(element, '*').some(hasMarker);
}

/** `one<br><br>two` is two paragraphs. */
function splitAtBlankLines(paragraph: HTMLElement): void {
	const children = Array.from(paragraph.childNodes);
	if (children.some((child) => BLOCK_TAGS.has(child.nodeName))) return;
	const parts: ChildNode[][] = [[]];
	let breaks: ChildNode[] = [];
	for (const child of children) {
		if (
			isBreak(child) ||
			(breaks.length && !child.textContent?.trim() && child.nodeType === 3)
		) {
			breaks.push(child);
			continue;
		}
		if (breaks.filter(isBreak).length > 1) parts.push([]);
		else parts[parts.length - 1].push(...breaks);
		breaks = [];
		parts[parts.length - 1].push(child);
	}
	if (parts.length === 1) return;
	const paragraphs = parts
		.filter((part) => part.length)
		.map((part) => {
			const next = paragraph.ownerDocument.createElement('p');
			next.append(...part);
			return next;
		});
	paragraph.replaceWith(...paragraphs);
}
