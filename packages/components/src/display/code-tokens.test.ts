import { describe, expect, it } from 'vitest';
import { tokenizeLine, type Token } from './code-tokens.js';

/** The non-plain tokens of a line, as `type:content` pairs */
const marks = (line: string, lang: string) =>
	tokenizeLine(line, lang)
		.filter((token: Token) => token.type !== 'plain')
		.map((token) => `${token.type}:${token.content}`);

/** Joining every token back together must give the original line */
const roundTrips = (line: string, lang: string) =>
	tokenizeLine(line, lang)
		.map((token) => token.content)
		.join('') === line;

describe('keywords followed by a parenthesis', () => {
	// The function-call pattern used to come first and win the tie, so control
	// flow keywords were coloured as calls.
	for (const keyword of ['if', 'for', 'while', 'switch', 'catch', 'return']) {
		it(`reads \`${keyword} (\` as a keyword in JS and TS`, () => {
			expect(marks(`${keyword} (x)`, 'js')[0]).toBe(`keyword:${keyword}`);
			expect(marks(`${keyword} (x)`, 'ts')[0]).toBe(`keyword:${keyword}`);
			expect(marks(`${keyword}(x)`, 'js')[0]).toBe(`keyword:${keyword}`);
		});
	}

	it('still reads a real call as a function', () => {
		expect(marks('doThing(1)', 'js')).toEqual(['function:doThing', 'number:1']);
		expect(marks('iffy(1)', 'ts')).toEqual(['function:iffy', 'number:1']);
	});

	it('applies to Python, SQL and Svelte too', () => {
		expect(marks('if (a):', 'python')[0]).toBe('keyword:if');
		expect(marks('print(a)', 'python')[0]).toBe('function:print');
		expect(marks('WHERE id IN (1, 2)', 'sql')).toContain('keyword:IN');
		expect(marks('count(*)', 'sql')[0]).toBe('function:count');
		expect(marks('{#if x}{/if}', 'svelte')).toEqual(['keyword:{#if', 'keyword:{/if}']);
		expect(marks('while (x) go()', 'svelte')).toEqual(['keyword:while', 'function:go']);
	});
});

describe('tokenizeLine', () => {
	it('returns one empty plain token for an empty line', () => {
		expect(tokenizeLine('', 'js')).toEqual([{ type: 'plain', content: '' }]);
		expect(tokenizeLine('', 'unknown')).toEqual([{ type: 'plain', content: '' }]);
	});

	it('leaves unknown languages as plain text', () => {
		expect(tokenizeLine('if (x) {}', 'brainfuck')).toEqual([
			{ type: 'plain', content: 'if (x) {}' },
		]);
	});

	it('never drops or duplicates characters', () => {
		const lines: [string, string][] = [
			['const a = "x" + 1; // done', 'js'],
			['let b: string = `t${c}`;', 'ts'],
			['<div class="a">hi</div>', 'html'],
			['.a { color: red; }', 'css'],
			['{ "k": [1, true, null] }', 'json'],
			['def f(x): return x # c', 'python'],
			['echo "$HOME" | grep x', 'bash'],
			['SELECT * FROM t -- c', 'sql'],
			['# Title with `code`', 'markdown'],
		];
		for (const [line, lang] of lines)
			expect(roundTrips(line, lang), `${lang}: ${line}`).toBe(true);
	});

	describe('JavaScript', () => {
		it('finds comments, strings, numbers, keywords and operators', () => {
			expect(marks('const a = 1.5; // note', 'javascript')).toEqual([
				'keyword:const',
				'operator:=',
				'number:1.5',
				'comment:// note',
			]);
			expect(marks(`let s = 'it\\'s' + "q"`, 'js')).toEqual([
				'keyword:let',
				'operator:=',
				"string:'it\\'s'",
				'operator:+',
				'string:"q"',
			]);
			expect(marks('/* block */ x', 'js')).toEqual(['comment:/* block */']);
			expect(marks('`tpl`', 'jsx')).toEqual(['string:`tpl`']);
		});

		it('does not colour a keyword inside a comment or string', () => {
			expect(marks('// if (x)', 'js')).toEqual(['comment:// if (x)']);
			expect(marks('"return (1)"', 'js')).toEqual(['string:"return (1)"']);
		});
	});

	describe('TypeScript', () => {
		it('knows the type-level keywords', () => {
			expect(marks('type A = keyof B', 'ts')).toEqual([
				'keyword:type',
				'operator:=',
				'keyword:keyof',
			]);
			expect(marks('x as unknown', 'typescript')).toEqual([
				'keyword:as',
				'keyword:unknown',
			]);
		});
	});

	describe('HTML', () => {
		it('finds tags, attributes, strings and comments', () => {
			expect(marks('<a href="/x">', 'html')).toEqual([
				'tag:<a',
				'attribute:href',
				'string:"/x"',
				'tag:>',
			]);
			expect(marks('<!-- c -->', 'xml')).toEqual(['comment:<!-- c -->']);
		});
	});

	describe('CSS', () => {
		it('finds selectors, properties, values and at-rules', () => {
			expect(marks('.card {', 'css')).toEqual(['variable:.card']);
			expect(marks('color: red;', 'css')).toEqual(['property:color', 'value:: red']);
			expect(marks('@media screen', 'css')).toEqual(['keyword:@media']);
		});
	});

	describe('JSON', () => {
		it('tells property names from string values', () => {
			expect(marks('"a": "b", "n": 2, "t": true, "z": null', 'json')).toEqual([
				'property:"a"',
				'string:"b"',
				'property:"n"',
				'number:2',
				'property:"t"',
				'keyword:true',
				'property:"z"',
				'keyword:null',
			]);
		});
	});

	describe('Python', () => {
		it('finds decorators, comments and keywords', () => {
			expect(marks('@cache', 'py')).toEqual(['decorator:@cache']);
			expect(marks('return None # x', 'py')).toEqual([
				'keyword:return',
				'keyword:None',
				'comment:# x',
			]);
		});
	});

	describe('Bash', () => {
		it('finds variables, strings and keywords', () => {
			expect(marks('if [ "$A" ]; then', 'sh')).toEqual([
				'keyword:if',
				'string:"$A"',
				'operator:;',
				'keyword:then',
			]);
			expect(marks('echo ${HOME}', 'bash')).toEqual(['keyword:echo', 'variable:${HOME}']);
		});
	});

	describe('SQL', () => {
		it('matches keywords in any case', () => {
			expect(marks("select 1 from t where a = 'x'", 'sql')).toEqual([
				'keyword:select',
				'number:1',
				'keyword:from',
				'keyword:where',
				'operator:=',
				"string:'x'",
			]);
		});
	});

	describe('Markdown', () => {
		it('finds headings, inline code, emphasis and links', () => {
			expect(marks('## Title', 'md')).toEqual(['heading:## Title']);
			expect(marks('a `b` **c** *d* [e](f)', 'markdown')).toEqual([
				'code:`b`',
				'bold:**c**',
				'italic:*d*',
				'link:[e](f)',
			]);
		});
	});
});
