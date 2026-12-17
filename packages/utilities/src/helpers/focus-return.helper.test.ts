// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { noteFocusReturn } from './focus-return.helper.js';

afterEach(() => {
	document.body.innerHTML = '';
});

const byId = (id: string) => document.getElementById(id)!;

describe('noteFocusReturn', () => {
	it('goes back to the opener while it is still there', () => {
		document.body.innerHTML =
			'<button id="opener">Delete</button><button id="next">Next</button><div id="dialog"><button>Cancel</button></div>';
		const find = noteFocusReturn(byId('dialog'), { opener: byId('opener') });
		expect(find()).toBe(byId('opener'));
	});

	it('goes to the element after the opener when the opener is gone', () => {
		document.body.innerHTML =
			'<button id="first">First</button><div id="row"><button id="opener">Delete</button></div><button id="next">Next</button><div id="dialog"><button>Cancel</button></div>';
		const find = noteFocusReturn(byId('dialog'), { opener: byId('opener') });
		byId('row').remove();
		expect(find()?.id).toBe('next');
	});

	it('goes to the element before when nothing comes after', () => {
		document.body.innerHTML =
			'<button id="first">First</button><div id="row"><button id="opener">Delete</button></div><div id="dialog"><button>Cancel</button></div>';
		const find = noteFocusReturn(byId('dialog'), { opener: byId('opener') });
		byId('row').remove();
		expect(find()?.id).toBe('first');
	});

	it('skips what cannot take focus', () => {
		document.body.innerHTML =
			'<button id="opener">Delete</button><button id="off" disabled>Off</button><div inert><button>Inert</button></div><span tabindex="-1">Script only</span><button id="next">Next</button>';
		const find = noteFocusReturn(
			byId('opener').parentElement!.appendChild(document.createElement('div')),
			{
				opener: byId('opener'),
			},
		);
		byId('opener').setAttribute('disabled', '');
		expect(find()?.id).toBe('next');
	});

	it('goes where the thing that held the opener sends it', () => {
		document.body.innerHTML =
			'<button id="before">Before</button><button id="trigger">Actions</button><div id="menu"><button id="item">Delete…</button></div><button id="after">After</button><div id="alert"><button>Cancel</button></div>';
		noteFocusReturn(byId('menu'), { opener: byId('trigger') });
		const find = noteFocusReturn(byId('alert'), { opener: byId('item') });
		byId('menu').remove();
		expect(find()?.id).toBe('trigger');
	});

	it('uses its own place without an opener, and a control that took it', () => {
		document.body.innerHTML =
			'<button id="before">Before</button><div id="callout"><button id="dismiss">×</button></div><button id="after">After</button>';
		const find = noteFocusReturn(byId('callout'));
		const again = document.createElement('button');
		again.id = 'again';
		byId('callout').replaceWith(again);
		expect(find()?.id).toBe('again');
	});

	it('looks only inside `within` when there is no opener', () => {
		document.body.innerHTML =
			'<button id="page">Page</button><div id="stack"><div id="one"><button id="close-one">×</button></div><div id="two"><button id="close-two">×</button></div></div>';
		const find = noteFocusReturn(byId('two'), { within: byId('stack') });
		expect(find()?.id).toBe('close-one');
		expect(noteFocusReturn(byId('stack'), { within: byId('stack') })()).toBeUndefined();
	});

	it('prefers the element it is handed while that can take focus', () => {
		document.body.innerHTML =
			'<button id="opener">Open</button><button id="tile">Tile</button><div id="dialog"></div>';
		const find = noteFocusReturn(byId('dialog'), { opener: byId('opener') });
		expect(find(byId('tile'))?.id).toBe('tile');
		byId('tile').remove();
		expect(find(byId('tile'))?.id).toBe('opener');
	});
});
