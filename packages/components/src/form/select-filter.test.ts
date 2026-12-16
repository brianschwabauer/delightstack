/**
 * Select's search keeps a label that has every query word, and ranks what it
 * keeps: a label that starts with the query beats one where every word starts
 * a word, which beats one that only contains them.
 */
import { describe, expect, it } from 'vitest';
import { filterOptions, matchRank } from './select-filter.js';

const STATES = [
	'Alabama',
	'Arkansas',
	'Kansas',
	'Kentucky',
	'New York',
	'North Kansas City',
].map((label) => ({ label, value: label }));

const labels = (opts: { label: string }[]) => opts.map((o) => o.label);

describe('filterOptions', () => {
	it('puts a label that starts with the query before one that contains it', () => {
		expect(labels(filterOptions(STATES, 'Kan'))).toEqual([
			'Kansas',
			'North Kansas City',
			'Arkansas',
		]);
	});

	it('ignores case and surrounding spaces', () => {
		expect(labels(filterOptions(STATES, '  kAN '))).toEqual(
			labels(filterOptions(STATES, 'Kan')),
		);
	});

	it('ranks a word start inside the label above a plain substring', () => {
		expect(labels(filterOptions(STATES, 'york'))).toEqual(['New York']);
		const opts = [{ label: 'Snowy Owl' }, { label: 'Barn Owl' }, { label: 'Owlet' }];
		expect(labels(filterOptions(opts, 'ow'))).toEqual(['Owlet', 'Snowy Owl', 'Barn Owl']);
	});

	it('keeps the given order within a rank', () => {
		expect(labels(filterOptions(STATES, 'k'))).toEqual([
			'Kansas',
			'Kentucky',
			'North Kansas City',
			// "k" only inside a word: Arkansas, then New York, in the given order
			'Arkansas',
			'New York',
		]);
	});

	it('returns every option for an empty query and none for a miss', () => {
		expect(filterOptions(STATES, '  ')).toBe(STATES);
		expect(filterOptions(STATES, 'zz')).toEqual([]);
	});

	it('keeps a label that has every query word, in any order', () => {
		const people = [
			{ label: 'Mabel Alderman' },
			{ label: 'Mabel Smith' },
			{ label: 'Alder Mabelson' },
		];
		expect(labels(filterOptions(people, 'mabel ald'))).toEqual([
			'Mabel Alderman',
			'Alder Mabelson',
		]);
		expect(labels(filterOptions(people, 'alderman mabel'))).toEqual(['Mabel Alderman']);
		expect(labels(filterOptions(STATES, 'new  york'))).toEqual(['New York']);
	});

	it('ignores accents on either side', () => {
		const opts = [{ label: 'José Núñez' }, { label: 'Renee Marchetti' }];
		expect(labels(filterOptions(opts, 'jose nunez'))).toEqual(['José Núñez']);
		expect(labels(filterOptions(opts, 'renée'))).toEqual(['Renee Marchetti']);
	});

	it('treats punctuation and hyphens as word breaks', () => {
		const opts = [{ label: 'Reprise' }, { label: 'Wilkes-Barre' }, { label: '(Barre)' }];
		expect(labels(filterOptions(opts, 'barre'))).toEqual(['Wilkes-Barre', '(Barre)']);
		expect(labels(filterOptions(opts, 'pri'))).toEqual(['Reprise']);
	});
});

describe('matchRank', () => {
	it('finds a word start after an earlier mid-word hit', () => {
		// "ark" first appears inside "Park", then starts the word "Ark"
		expect(matchRank('Park Ark', 'ark')).toBe(1);
		expect(matchRank('Parkland', 'ark')).toBe(2);
		expect(matchRank('Arkansas', 'ark')).toBe(0);
		expect(matchRank('Ohio', 'ark')).toBe(-1);
	});

	it('treats non-Latin letters as part of a word', () => {
		expect(matchRank('Zürich', 'rich')).toBe(2);
		expect(matchRank('Zürich', 'zur')).toBe(0);
		expect(matchRank('São Paulo', 'paulo')).toBe(1);
	});
});
