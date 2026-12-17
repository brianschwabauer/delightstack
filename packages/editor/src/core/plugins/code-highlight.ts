import { Plugin, PluginKey, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
// The file export, not the barrel: the barrel's value edge to the tokenizer
// is exactly what DS-13 measures (see the comment in display/index.ts).
import {
	tokenizeLine,
	type Token as CodeToken,
} from '@delightstack/components/display/code-tokens';

/**
 * Live syntax highlighting for editable code blocks, as inline decorations
 * using the SAME tokenizer and `token-<type>` classes as the design system's
 * `Code` component — toggling a document between editable and read-only no
 * longer restyles every code block.
 *
 * Tokenization is per-line regex work, cached per node (nodes are
 * immutable). An edit maps the previous decorations through the change and
 * rebuilds only the code blocks whose node changed: a keystroke in one block
 * of a long document touches that block alone, not every block's tokens.
 */

export const codeHighlightKey = new PluginKey<DecorationSet>('code_highlight');

const token_cache = new WeakMap<PMNode, CodeToken[][]>();

function tokensFor(node: PMNode): CodeToken[][] {
	let tokens = token_cache.get(node);
	if (!tokens) {
		const language =
			(typeof node.attrs.language === 'string' && node.attrs.language) || 'plaintext';
		tokens = node.textContent.split('\n').map((line) => tokenizeLine(line, language));
		token_cache.set(node, tokens);
	}
	return tokens;
}

function blockDecorations(node: PMNode, pos: number, into: Decoration[]): void {
	let offset = pos + 1;
	for (const line of tokensFor(node)) {
		for (const token of line) {
			if (token.type !== 'plain' && token.content) {
				into.push(
					Decoration.inline(offset, offset + token.content.length, {
						class: `token-${token.type}`,
					}),
				);
			}
			offset += token.content.length;
		}
		offset += 1; // the newline character
	}
}

function isCodeBlock(node: PMNode): boolean {
	return !!node.type.spec.code && node.isTextblock;
}

/** Every code block's decorations, from scratch. */
export function buildDecorations(doc: PMNode): DecorationSet {
	const decorations: Decoration[] = [];
	doc.descendants((node, pos) => {
		if (!isCodeBlock(node)) return true;
		blockDecorations(node, pos, decorations);
		return false;
	});
	return DecorationSet.create(doc, decorations);
}

/**
 * The previous decorations, carried through `tr`. A node the transaction left
 * alone is the same object at its mapped position, so its subtree is skipped;
 * a code block that changed gets its decorations rebuilt.
 */
function updateDecorations(tr: Transaction, previous: DecorationSet): DecorationSet {
	let set = previous.map(tr.mapping, tr.doc);
	const inverse = tr.mapping.invert();
	const before = tr.before;
	const stale: Decoration[] = [];
	const fresh: Decoration[] = [];
	tr.doc.descendants((node, pos) => {
		const start = inverse.mapResult(pos, 1);
		const end = inverse.mapResult(pos + node.nodeSize, -1);
		if (
			!start.deletedAfter &&
			!end.deletedBefore &&
			end.pos - start.pos === node.nodeSize &&
			start.pos + node.nodeSize <= before.content.size &&
			before.nodeAt(start.pos) === node
		) {
			return false;
		}
		if (!isCodeBlock(node)) return true;
		stale.push(...set.find(pos, pos + node.nodeSize));
		blockDecorations(node, pos, fresh);
		return false;
	});
	if (stale.length) set = set.remove(stale);
	if (fresh.length) set = set.add(tr.doc, fresh);
	return set;
}

export function codeHighlight(): Plugin<DecorationSet> {
	return new Plugin<DecorationSet>({
		key: codeHighlightKey,
		state: {
			init: (_config, state) => buildDecorations(state.doc),
			apply(tr, value) {
				if (!tr.docChanged) return value;
				return updateDecorations(tr, value);
			},
		},
		props: {
			decorations(state) {
				return codeHighlightKey.getState(state);
			},
		},
	});
}
