import { describe, expect, it } from 'vitest';
import { cleanPastedHTML } from './paste-html.js';

const clean = (html: string) => cleanPastedHTML(html, { inline_cells: true });
/** The result without attributes nobody parses, so an expectation stays short. */
const shape = (html: string) =>
	clean(html)
		.replace(/ (style|class|dir|role|aria-\w+|id)="[^"]*"/g, '')
		.replace(/>\s+</g, '><')
		.trim();

describe('lists', () => {
	it('builds lists out of Word paragraphs', () => {
		const item = (level: number, marker: string, text: string) =>
			`<p class=MsoListParagraph style='text-indent:-.25in;mso-list:l0 level${level} lfo1'><!--[if !supportLists]--><span style='font-family:Symbol'><span style='mso-list:Ignore'>${marker}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp; </span></span></span><!--[endif]-->${text}<o:p></o:p></p>`;
		expect(
			shape(
				`<p class=MsoNormal>Intro</p>${item(1, '·', 'One')}${item(2, 'o', 'Deep')}${item(1, '·', 'Two')}<p>Then</p>${item(1, '2.', 'Second')}${item(1, '3.', 'Third')}`,
			),
		).toBe(
			'<p>Intro</p><ul><li><p>One</p><ul><li><p>Deep</p></li></ul></li><li><p>Two</p></li></ul>' +
				'<p>Then</p><ol start="2"><li><p>Second</p></li><li><p>Third</p></li></ol>',
		);
	});

	it('joins the one-item lists Word for the web writes', () => {
		const item = (level: number, text: string) =>
			`<div class="ListContainerWrapper"><ul><li data-aria-level="${level}"><p>${text}</p></li></ul></div>`;
		expect(shape(item(1, 'a') + item(2, 'b') + item(2, 'c') + item(1, 'd'))).toBe(
			'<ul><li data-aria-level="1"><p>a</p><ul><li data-aria-level="2"><p>b</p></li><li data-aria-level="2"><p>c</p></li></ul></li><li data-aria-level="1"><p>d</p></li></ul>',
		);
	});

	it('moves a list written straight inside a list into the item before it', () => {
		expect(shape('<ul><li>a</li><ul><li>b</li></ul><li>c</li></ul>')).toBe(
			'<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>',
		);
	});

	it.each([
		[
			'GitHub',
			'<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" checked disabled> a</li><li class="task-list-item"><input type="checkbox" disabled> b</li></ul>',
		],
		[
			'Google Docs',
			'<ul><li role="checkbox" aria-checked="true"><img src="data:image/png;base64,x" alt="checked">a</li><li role="checkbox" aria-checked="false"><img src="data:image/png;base64,x" alt="unchecked">b</li></ul>',
		],
		[
			'Tiptap',
			'<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked><span></span></label>a</li><li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label>b</li></ul>',
		],
		['Notion', '<ul><li>[x] a</li><li>[ ] b</li></ul>'],
	])('reads the checklist %s writes', (_source, html) => {
		expect(
			shape(html)
				.replace(/ data-(type|checked)="\w+"/g, '')
				.replace(/<li([^>]*)>\s+/g, '<li$1>'),
		).toBe(
			'<ul data-todo-list="true"><li data-todo="checked">a</li><li data-todo="unchecked">b</li></ul>',
		);
	});

	it('splits a list that is only partly a checklist', () => {
		expect(shape('<ul><li>a</li><li><input type="checkbox">b</li></ul>')).toBe(
			'<ul><li>a</li></ul><ul data-todo-list="true"><li data-todo="unchecked">b</li></ul>',
		);
	});
});

describe('code', () => {
	it('keeps only the code of a ChatGPT block, and its language', () => {
		expect(
			clean(
				'<pre><div><div>python</div><div><button>Copy code</button></div><div><code class="whitespace-pre! language-python"><span>def</span> f():\n    pass\n</code></div></div></pre>',
			),
		).toBe('<pre><code class="language-python">def f():\n    pass</code></pre>');
	});

	it('reads the language GitHub puts on the box around it', () => {
		expect(
			clean(
				'<div class="highlight highlight-source-js"><pre>const a = 1;\nconst b = 2;</pre><div class="zeroclipboard-container"><clipboard-copy>Copy</clipboard-copy></div></div>',
			),
		).toContain('<pre><code class="language-js">const a = 1;\nconst b = 2;</code></pre>');
	});

	it('makes one block of a code editor’s lines', () => {
		const box = (lines: string) =>
			`<div style="font-family: Menlo, monospace; white-space: pre;">${lines}</div>`;
		expect(clean(box('<div><span>if (a) {</span></div><br><div>  b</div>'))).toBe(
			'<pre><code>if (a) {\n\n  b</code></pre>',
		);
		expect(clean(box('<div><span>word</span></div>'))).toBe('word');
	});

	it('leaves line numbers behind', () => {
		expect(
			clean(
				'<pre><code><span class="line"><span class="lineno">1</span>a</span>\n<span class="line"><span class="lineno">2</span>b</span></code></pre>',
			),
		).toBe('<pre><code>a\nb</code></pre>');
	});
});

describe('tables', () => {
	it('reads a Google Docs table', () => {
		expect(
			clean(
				'<b style="font-weight:normal" id="docs-internal-guid-1"><div dir="ltr"><table><colgroup><col></colgroup><tbody><tr><td><p>Name</p></td><td><p style="text-align:right">Cost</p></td></tr><tr><td><p>Tea</p><p>green</p></td><td><p>3</p></td></tr></tbody></table></div></b>',
			).replace(/<\/?(div|colgroup|col|tbody)[^>]*>/g, ''),
		).toBe(
			'<table><tr><th>Name</th><th style="text-align: right;">Cost</th></tr><tr><td>Tea<br>green</td><td>3</td></tr></table>',
		);
	});

	it('fills in what merged cells covered', () => {
		expect(
			shape(
				'<table><tr><th rowspan="2">a</th><th colspan="2">b</th></tr><tr><td>c</td><td>d</td></tr></table>',
			),
		).toBe(
			'<table><tbody><tr><th>a</th><th>b</th><th></th></tr><tr><td></td><td>c</td><td>d</td></tr></tbody></table>',
		);
	});

	it('unwraps a table that was only layout', () => {
		expect(
			shape(
				'<table><tr><td><table><tr><td><p>One</p><p>Two</p></td></tr></table></td></tr></table>',
			),
		).toBe('<div><div><p>One</p><p>Two</p></div></div>');
	});

	it('leaves part of a table alone', () => {
		expect(clean('<td>a</td><td>b</td>')).toBe('<td>a</td><td>b</td>');
	});
});

describe('text', () => {
	it('makes paragraphs of blank lines and drops the empty ones', () => {
		expect(shape('<p>a<br><br>b<br>c</p><p>&nbsp;</p><div><br></div><p>d</p>')).toBe(
			'<p>a</p><p>b<br>c</p><p>d</p>',
		);
		expect(shape('a<br><br>b')).toBe('<p>a</p><p>b</p>');
		expect(shape('</p><p>a</p><br><p>b</p>')).toBe('<p>a</p><p>b</p>');
	});

	it('drops heading anchors, hidden text and page buttons', () => {
		expect(
			shape(
				'<h2><a href="https://a.co/#x" class="anchor">#</a>Title</h2><button>Share</button><p>Text<span style="display:none">no</span></p>',
			),
		).toBe('<h2>Title</h2><p>Text</p>');
	});

	it('does not underline a link', () => {
		expect(
			clean(
				'<p><a href="https://a.co" style="text-decoration:none"><span style="text-decoration:underline">x</span></a></p>',
			),
		).not.toContain('underline');
	});

	it('keeps an emoji that was drawn as a picture', () => {
		expect(clean('<p>Hi <img class="emoji" alt="🎉" src="x.png"></p>')).toBe(
			'<p>Hi 🎉</p>',
		);
	});

	it('leaves ProseMirror’s own clipboard as it is', () => {
		const html =
			'<p data-pm-slice="1 1 []">a<br><br>b</p><p></p><ul data-todo-list="true"><li data-todo="checked"><p>c</p></li></ul>';
		expect(clean(html)).toBe(html);
	});
});
