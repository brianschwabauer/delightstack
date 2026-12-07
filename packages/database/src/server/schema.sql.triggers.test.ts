/**
 * The change-capture triggers stay under workerd SQLite's function-argument
 * cap (SQLITE_MAX_FUNCTION_ARG, 127), and still record the whole old row.
 *
 * The suite runs on `node:sqlite`, whose cap is 1,000, so a wide table never
 * fails here the way it fails in a Durable Object. The first test asserts the
 * limit on the DDL itself; the second runs the update trigger over a wide
 * table to prove the split before-image is the same object one call builds.
 */

import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
	BEFORE_IMAGE_PAIRS,
	CHANGES_TABLE,
	changeTriggerStatements,
} from './schema.sql.js';

const WORKERD_MAX_FUNCTION_ARG = 127;

const COLUMNS = Array.from({ length: 130 }, (_, index) => `c_${index}`);

/** Every `json_object(…)` / `json_set(…)` call in `sql` with its argument count. */
function jsonCallArgumentCounts(sql: string): number[] {
	const counts: number[] = [];
	const call = /json_(?:object|set)\(/g;
	for (let match = call.exec(sql); match; match = call.exec(sql)) {
		let depth = 1;
		let args = 1;
		let quoted = false;
		for (
			let index = match.index + match[0].length;
			index < sql.length && depth > 0;
			index++
		) {
			const char = sql[index];
			if (char === "'") quoted = !quoted;
			if (quoted) continue;
			if (char === '(') depth++;
			else if (char === ')') depth--;
			else if (char === ',' && depth === 1) args++;
		}
		counts.push(args);
	}
	return counts;
}

describe('changeTriggerStatements', () => {
	it('keeps every JSON call under the workerd argument cap', () => {
		const statements = changeTriggerStatements('wide', 'id', COLUMNS);
		const counts = statements.flatMap(([, ddl]) => jsonCallArgumentCounts(ddl));
		expect(counts.length).toBeGreaterThan(0);
		expect(Math.max(...counts)).toBeLessThanOrEqual(WORKERD_MAX_FUNCTION_ARG);
		expect(Math.max(...counts)).toBe(BEFORE_IMAGE_PAIRS * 2 + 1);
	});

	it('records the whole old row of a wide table', () => {
		const db = new DatabaseSync(':memory:');
		const columns = ['id', ...COLUMNS, 'updated_at', '_w'];
		db.exec(
			`CREATE TABLE wide (id TEXT PRIMARY KEY, ${COLUMNS.map((c) => `"${c}"`).join(', ')}, updated_at INTEGER, _w INTEGER DEFAULT 0);`,
		);
		db.exec(
			`CREATE TABLE "${CHANGES_TABLE}" (entity_type TEXT, entity_id TEXT, op TEXT, before TEXT, stamped INTEGER);`,
		);
		for (const [, ddl] of changeTriggerStatements('wide', 'id', COLUMNS)) {
			if (!ddl.includes('AFTER UPDATE')) continue;
			db.exec(ddl);
		}
		const values = COLUMNS.map((_, index) => (index % 7 === 0 ? null : `v${index}`));
		db.prepare(
			`INSERT INTO wide (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
		).run('row', ...values, 1, 0);
		db.exec(`UPDATE wide SET c_1 = 'changed' WHERE id = 'row';`);

		const row = db.prepare(`SELECT op, before FROM "${CHANGES_TABLE}"`).get() as {
			op: string;
			before: string;
		};
		expect(row.op).toBe('update');
		expect(JSON.parse(row.before)).toEqual(
			Object.fromEntries(COLUMNS.map((column, index) => [column, values[index]])),
		);
		db.close();
	});
});
