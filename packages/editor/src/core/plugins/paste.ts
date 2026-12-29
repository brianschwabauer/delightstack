import { Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import { Fragment, Node as PMNode, Slice, type MarkType } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import type { Editor } from '../editor.svelte.js';
import { looksLikeMarkdown, parseMarkdown } from '../markdown.js';
import type { JSONContent, MarkdownHooks } from '../../types/index.js';
import { cleanPastedHTML } from './paste-html.js';

export const pasteKey = new PluginKey('paste');

export interface PasteOptions {
	/**
	 * Parse plain-text markdown pastes into rich content. Default true.
	 *
	 * This is the switch, not the dialect: which parser runs is the `markdown`
	 * option on {@link EditorOptions} (see {@link MarkdownHooks}). Setting this
	 * to false turns the markdown path off whether or not an app supplied one.
	 */
	markdown?: boolean;
	/** Extra HTML transform applied before the built-in cleanup */
	transform_html?: (html: string) => string;
}

const URL_PATTERN = /^https?:\/\/\S+$/i;

/**
 * Paste handling:
 * - HTML from Word, Google Docs, GitHub, chat apps and code editors is rewritten
 *   into plain lists, to-dos, code blocks and tables before ProseMirror parses it
 * - code copied in VS Code keeps its language, and markdown copied there is parsed
 * - a URL pasted over selected text becomes a link
 * - a URL pasted on an empty paragraph becomes an embed (when a block's
 *   `paste.match_url` claims it) or a link
 * - plain text that looks like markdown is parsed into rich blocks, by the
 *   app's dialect when one is supplied and by the built-in parser otherwise
 *
 * **When the clipboard carries both `text/html` and `text/plain`, HTML wins.**
 * Markdown is the fallback flavour, not the preferred one: an editor's own copy
 * writes both, and its HTML carries everything the schema knows — attributes,
 * block ids, marks a dialect has no spelling for — while its markdown is only
 * what markdown can hold.
 */
export function paste(
	editor: Editor,
	options: PasteOptions = {},
	hooks: MarkdownHooks = {},
): Plugin {
	const looks_like = hooks.looks_like ?? looksLikeMarkdown;
	const app_parse = hooks.parse;
	const parse = (text: string, view: EditorView): JSONContent | JSONContent[] | null =>
		app_parse ? app_parse(text, { schema: view.state.schema }) : parseMarkdown(text);
	return new Plugin({
		key: pasteKey,
		props: {
			// Every pasted or dropped link — HTML, markdown, another editor's
			// content — goes through the same check the link editor uses
			transformPasted(slice, view) {
				const link = view.state.schema.marks.link;
				if (!link) return slice;
				return new Slice(
					checkLinks(slice.content, link, (href) => editor.validateLink(href)),
					slice.openStart,
					slice.openEnd,
				);
			},
			transformPastedHTML(html, view) {
				const transformed = options.transform_html ? options.transform_html(html) : html;
				return cleanPastedHTML(transformed, {
					inline_cells: Object.values(view.state.schema.nodes).some(
						(type) => type.spec.tableRole === 'cell' && type.inlineContent,
					),
				});
			},
			handlePaste(view, event, slice) {
				const clipboard = event.clipboardData;
				if (!clipboard) return false;
				// Inside a code block everything pastes as plain text — no
				// linkifying, no markdown parsing (a pasted shell script must
				// not become headings and bullet lists)
				if (view.state.selection.$from.parent.type.spec.code) return false;
				const text = clipboard.getData('text/plain').trim();
				const code_mode = codeEditorMode(clipboard);
				const is_source = code_mode !== null && !/^(markdown|plaintext)$/.test(code_mode);
				if (is_source && pasteCode(view, clipboard.getData('text/plain'), code_mode)) {
					return true;
				}
				// What a code editor draws around markdown or plain text is only colors
				const hasHTML = code_mode === null && clipboard.types.includes('text/html');

				// --- single URL pastes ---
				if (text && URL_PATTERN.test(text) && !/\s/.test(text)) {
					const { selection, schema } = view.state;
					const href = editor.validateLink(text);
					const link = href ? schema.marks.link : undefined;
					const parent = selection.$from.parent;
					const links_allowed = link && parent.type.allowsMarkType(link);
					// Over a text selection → make it a link
					if (!selection.empty && selection instanceof TextSelection && links_allowed) {
						view.dispatch(
							view.state.tr
								.removeMark(selection.from, selection.to, link)
								.addMark(selection.from, selection.to, link.create({ href })),
						);
						return true;
					}
					if (selection.empty && parent.isTextblock) {
						// On an empty paragraph → embed (if a block claims the URL)
						if (parent.type === schema.nodes.paragraph && parent.content.size === 0) {
							const url = parseURL(text);
							if (url) {
								for (const block of editor.blocks.values()) {
									const attrs = block.paste?.match_url?.(url);
									if (attrs && schema.nodes[block.name]) {
										editor.insertBlock(block.name, attrs);
										return true;
									}
								}
							}
						}
						// Otherwise paste the URL as a ready-made link
						if (links_allowed) {
							view.dispatch(
								view.state.tr
									.replaceSelectionWith(schema.text(text, [link.create({ href })]), false)
									// Typing after the pasted link stays plain text
									.removeStoredMark(link),
							);
							return true;
						}
					}
					return false;
				}

				// --- markdown plain-text pastes (only when there's no HTML flavor) ---
				if (options.markdown !== false && text && !hasHTML && looks_like(text)) {
					const parsed = parse(text, view);
					const blocks = parsed === null ? [] : Array.isArray(parsed) ? parsed : [parsed];
					if (blocks.length) {
						const nodes = jsonToNodes(view, blocks);
						if (nodes) {
							// Through `transformPasted`, like every other paste: what
							// arrived came off the clipboard whatever its flavour was,
							// and the block-id plugin's "an id from elsewhere is not an
							// id" rule has to see it.
							// Every plugin's hook, in order — `someProp` stops at
							// the first one that returns a value.
							let slice_to_insert = sliceFromNodes(nodes);
							view.someProp('transformPasted', (f) => {
								slice_to_insert = f(slice_to_insert, view, true);
							});
							const tr = view.state.tr.replaceSelection(slice_to_insert);
							view.dispatch(tr.scrollIntoView());
							return true;
						}
					}
				}

				if (code_mode !== null) return view.pasteText(text);
				void slice;
				return false;
			},
		},
	});
}

/** The language VS Code says its selection is in, `null` from anywhere else. */
function codeEditorMode(clipboard: DataTransfer): string | null {
	const data = clipboard.getData('vscode-editor-data');
	if (!data) return null;
	try {
		const { mode } = JSON.parse(data) as { mode?: unknown };
		return typeof mode === 'string' ? mode : '';
	} catch {
		return '';
	}
}

/** VS Code's names for the languages that have a shorter one everywhere else. */
const EDITOR_MODES: Record<string, string> = {
	typescriptreact: 'tsx',
	javascriptreact: 'jsx',
	shellscript: 'sh',
};

/** Several lines of source are a code block; part of one line is only words. */
function pasteCode(view: EditorView, source: string, mode: string): boolean {
	const { code_block } = view.state.schema.nodes;
	const text = source.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
	if (!code_block || !text.includes('\n')) return false;
	const block = code_block.create(
		{ language: EDITOR_MODES[mode] ?? mode },
		view.state.schema.text(text),
	);
	view.dispatch(view.state.tr.replaceSelectionWith(block).scrollIntoView());
	return true;
}

/**
 * Drops link marks whose href `validate` refuses and rewrites the ones it
 * normalizes. Text is kept either way.
 */
function checkLinks(
	fragment: Fragment,
	link: MarkType,
	validate: (href: string) => string | null,
): Fragment {
	const nodes: PMNode[] = [];
	fragment.forEach((node) => {
		if (!node.isText) {
			nodes.push(node.copy(checkLinks(node.content, link, validate)));
			return;
		}
		const mark = link.isInSet(node.marks);
		if (!mark) {
			nodes.push(node);
			return;
		}
		const href = validate(String(mark.attrs.href ?? ''));
		const marks = mark.removeFromSet(node.marks);
		nodes.push(
			node.mark(href ? link.create({ ...mark.attrs, href }).addToSet(marks) : marks),
		);
	});
	return Fragment.fromArray(nodes);
}

function parseURL(text: string): URL | null {
	try {
		return new URL(text);
	} catch {
		return null;
	}
}

function jsonToNodes(view: EditorView, blocks: unknown[]): PMNode[] | null {
	try {
		return blocks.map((block) => {
			const node = PMNode.fromJSON(view.state.schema, block);
			// `fromJSON` builds whatever it is given; a paragraph inside a
			// heading would only fail later, inside the replace
			node.check();
			return node;
		});
	} catch {
		// Schema mismatch (a disabled node, content the schema does not allow):
		// decline, and the paste falls through to the next handler
		return null;
	}
}

function sliceFromNodes(nodes: PMNode[]): Slice {
	// A parse that produced exactly one paragraph is an *inline* paste: the
	// markdown was `` `code` `` or `[text](href)` or a sentence, and it belongs
	// in the textblock the caret is in. Opening both ends is what tells
	// `replaceSelection` to merge it there rather than to split the paragraph
	// around it — a link pasted mid-sentence must not leave three paragraphs
	// where there was one. Anything else (a heading, a list, two paragraphs)
	// is structure the markdown asked for, and pastes as whole blocks.
	const only = nodes.length === 1 ? nodes[0] : null;
	if (only && only.type === only.type.schema.nodes.paragraph && only.isTextblock) {
		return new Slice(Fragment.from(only), 1, 1);
	}
	// openStart/openEnd 0: paste as whole blocks
	return new Slice(Fragment.from(nodes), 0, 0);
}
