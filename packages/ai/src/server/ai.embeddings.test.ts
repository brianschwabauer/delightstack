import { describe, it, expect, vi } from 'vitest';
import { aiEmbeddings } from './ai.embeddings.js';
import type { AiGatewayClient } from './ai.gateway.js';
import type { EmbeddingOptions, EmbeddingResult } from '../types/index.js';

type Row = Record<string, unknown> & { id: string };

/**
 * Just enough of DatabaseServer for the embedding processor's queries.
 * `exec` returns rows as stored; `get` returns them through `parse`, the way
 * the real db.get() parses JSON and boolean columns.
 */
function createDb(rows: Row[], parse: (row: Row) => Row = (row) => ({ ...row })) {
	const table = new Map(rows.map((row) => [row.id, { ...row }]));
	const db = {
		table,
		armAlarm: vi.fn(async (_at: number) => {}),
		get(_entity_type: string, id: string) {
			const row = table.get(id);
			if (!row) throw { status: 404 };
			return parse(row);
		},
		update(_entity_type: string, id: string, data: Record<string, unknown>) {
			table.set(id, { ...table.get(id)!, ...data });
		},
		exec(sql: string, ...params: unknown[]) {
			const status = sql.match(/embedding_status = '(\w+)'/)?.[1];
			if (sql.startsWith('UPDATE')) {
				for (const id of params)
					db.update('article', id as string, { embedding_status: 'processing' });
				return [];
			}
			if (sql.includes('WHERE id = ?')) {
				const row = table.get(params[0] as string);
				return row ? [{ ...row }] : [];
			}
			const matching = [...table.values()].filter(
				(row) => row.embedding_status === status,
			);
			if (sql.includes('COUNT(*)')) return [{ count: matching.length }];
			return matching.map((row) => ({ ...row }));
		},
	};
	return db;
}

function setup(
	rows: Row[],
	embed: (options: EmbeddingOptions) => Promise<EmbeddingResult>,
	{
		source_fields = ['title'],
		parse,
	}: { source_fields?: string[]; parse?: (row: Row) => Row } = {},
) {
	const db = createDb(rows, parse);
	const gateway = { embed: vi.fn(embed) } as unknown as AiGatewayClient & {
		embed: ReturnType<typeof vi.fn>;
	};
	const embeddings = aiEmbeddings(db as unknown as Parameters<typeof aiEmbeddings>[0], {
		ai: () => ({}) as Ai,
		fields: [{ entity_type: 'article', source_fields }],
		gateway_client: gateway,
	});
	return { db, gateway, embeddings };
}

const vectorsFor = (input: string | string[]) =>
	(Array.isArray(input) ? input : [input]).map((_, index) => [index, 1]);

describe('embedding race', () => {
	it('discards a vector whose source text changed during the request', async () => {
		const context = setup(
			[{ id: 'a1', title: 'old title', embedding_status: 'pending' }],
			async (options) => {
				// The record is edited while the embed request is in flight
				db.update('article', 'a1', { title: 'new title' });
				return {
					vectors: vectorsFor(options.input),
					model: 'm',
					usage: { prompt_tokens: 0, total_tokens: 0 },
				};
			},
		);
		// The embed callback above runs during processAlarm, after this is set
		const db = context.db;

		await context.embeddings.processAlarm();

		const row = db.table.get('a1')!;
		expect(row.embedding).toBeUndefined();
		expect(row.embedding_status).toBe('pending');
		// And the next run is scheduled to embed the new text
		expect(context.db.armAlarm).toHaveBeenCalled();

		context.gateway.embed.mockImplementation(async (options: EmbeddingOptions) => ({
			vectors: vectorsFor(options.input),
			model: 'm',
			usage: { prompt_tokens: 0, total_tokens: 0 },
		}));
		await context.embeddings.processAlarm();
		expect(context.gateway.embed).toHaveBeenLastCalledWith({
			input: ['new title'],
			model: '@cf/baai/bge-base-en-v1.5',
		});
		expect(db.table.get('a1')!.embedding_status).toBe('embedded');
	});

	it('stores the vector when the text did not change', async () => {
		const { db, embeddings } = setup(
			[{ id: 'a1', title: 'same', embedding_status: 'pending' }],
			async (options) => ({
				vectors: vectorsFor(options.input),
				model: 'm',
				usage: { prompt_tokens: 0, total_tokens: 0 },
			}),
		);

		await embeddings.processAlarm();

		expect(db.table.get('a1')).toMatchObject({
			embedding: [0, 1],
			embedding_status: 'embedded',
			embedding_model: '@cf/baai/bge-base-en-v1.5',
		});
	});

	it('embeds a record with a JSON array source field in one run, with no second call', async () => {
		const { db, gateway, embeddings } = setup(
			[{ id: 'a1', title: 'Post', tags: '["a","b"]', embedding_status: 'pending' }],
			async (options) => ({
				vectors: vectorsFor(options.input),
				model: 'm',
				usage: { prompt_tokens: 0, total_tokens: 0 },
			}),
			{
				source_fields: ['title', 'tags'],
				parse: (row) => ({ ...row, tags: JSON.parse(row.tags as string) as string[] }),
			},
		);

		await embeddings.processAlarm();

		// The text comes from the raw row, so existing vectors keep their shape
		expect(gateway.embed).toHaveBeenCalledWith({
			input: ['Post\n["a","b"]'],
			model: '@cf/baai/bge-base-en-v1.5',
		});
		expect(db.table.get('a1')).toMatchObject({
			embedding: [0, 1],
			embedding_status: 'embedded',
		});
		expect(db.armAlarm).not.toHaveBeenCalled();

		await embeddings.processAlarm();
		expect(gateway.embed).toHaveBeenCalledTimes(1);
	});
});

describe('batching', () => {
	it('embeds all pending records of one run in a single call, matching vectors by position', async () => {
		const { db, gateway, embeddings } = setup(
			[
				{ id: 'a1', title: 'first', embedding_status: 'pending' },
				{ id: 'a2', title: 'second', embedding_status: 'pending' },
				{ id: 'a3', title: 'third', embedding_status: 'pending' },
			],
			async (options) => ({
				vectors: vectorsFor(options.input),
				model: 'm',
				usage: { prompt_tokens: 0, total_tokens: 0 },
			}),
		);

		await embeddings.processAlarm();

		expect(gateway.embed).toHaveBeenCalledTimes(1);
		expect(gateway.embed).toHaveBeenCalledWith({
			input: ['first', 'second', 'third'],
			model: '@cf/baai/bge-base-en-v1.5',
		});
		expect(db.table.get('a1')!.embedding).toEqual([0, 1]);
		expect(db.table.get('a2')!.embedding).toEqual([1, 1]);
		expect(db.table.get('a3')!.embedding).toEqual([2, 1]);
	});

	it('when every call fails, each record goes back to pending with its error', async () => {
		const { db, gateway, embeddings } = setup(
			[
				{ id: 'a1', title: 'first', embedding_status: 'pending' },
				{ id: 'a2', title: 'second', embedding_status: 'pending' },
			],
			async () => ({
				vectors: [],
				model: 'm',
				usage: { prompt_tokens: 0, total_tokens: 0 },
			}),
		);

		await embeddings.processAlarm();

		// The batch call, then one call per record
		expect(gateway.embed).toHaveBeenCalledTimes(3);
		for (const id of ['a1', 'a2']) {
			const row = db.table.get(id)!;
			expect(row.embedding_status).toBe('pending');
			expect(row.embedding_error).toMatch(/Expected 1 embedding vectors, got 0/);
			expect(row.embedding).toBeUndefined();
		}
	});

	it('a failed batch falls back to one call per record, so only the bad input is charged', async () => {
		const { db, gateway, embeddings } = setup(
			[
				{ id: 'a1', title: 'first', embedding_status: 'pending' },
				{ id: 'a2', title: 'poison', embedding_status: 'pending' },
				{ id: 'a3', title: 'third', embedding_status: 'pending' },
			],
			async (options) => {
				const input = Array.isArray(options.input) ? options.input : [options.input];
				if (input.includes('poison')) throw new Error('input rejected');
				return {
					vectors: vectorsFor(input),
					model: 'm',
					usage: { prompt_tokens: 0, total_tokens: 0 },
				};
			},
		);

		await embeddings.processAlarm();

		expect(gateway.embed).toHaveBeenCalledTimes(4);
		expect(gateway.embed).toHaveBeenNthCalledWith(1, {
			input: ['first', 'poison', 'third'],
			model: '@cf/baai/bge-base-en-v1.5',
		});
		expect(db.table.get('a1')).toMatchObject({
			embedding: [0, 1],
			embedding_status: 'embedded',
		});
		expect(db.table.get('a3')).toMatchObject({
			embedding: [0, 1],
			embedding_status: 'embedded',
		});
		const poison = db.table.get('a2')!;
		expect(poison.embedding_status).toBe('pending');
		expect(poison.embedding_error).toBe('input rejected');
		expect(poison.embedding).toBeUndefined();
	});

	it('a single record that fails is charged once, with no second call', async () => {
		const { db, gateway, embeddings } = setup(
			[{ id: 'a1', title: 'poison', embedding_status: 'pending' }],
			async () => {
				throw new Error('input rejected');
			},
		);

		await embeddings.processAlarm();

		expect(gateway.embed).toHaveBeenCalledTimes(1);
		expect(db.table.get('a1')).toMatchObject({
			embedding_status: 'pending',
			embedding_error: 'input rejected',
		});
	});
});

describe('errors', () => {
	it('reembed() of an unknown entity type throws a DelightError', async () => {
		const { embeddings } = setup([], async () => {
			throw new Error('unused');
		});
		await expect(embeddings.reembed('secret_table', 'x')).rejects.toMatchObject({
			name: 'DelightError',
			status: 400,
			code: 'UNKNOWN_ENTITY_TYPE',
		});
	});
});

describe('alarm', () => {
	// The re-arm after a run that leaves records pending is covered by
	// 'discards a vector whose source text changed during the request'.
	it('asks for the alarm through db.armAlarm, for now', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			const now = Date.now();
			const { db, embeddings } = setup(
				[
					{ id: 'a1', title: 'First', embedding_status: 'embedded' },
					{ id: 'a2', title: 'Second' },
				],
				async (options) => ({
					vectors: vectorsFor(options.input),
					model: 'm',
					usage: { prompt_tokens: 0, total_tokens: 0 },
				}),
			);

			await embeddings.scheduleIfChanged('article', 'a1', { id: 'a1', title: 'Edited' });
			await embeddings.reembed('article', 'a1');
			await embeddings.backfill('article');
			expect(db.armAlarm.mock.calls).toEqual([[now], [now], [now]]);
		} finally {
			vi.useRealTimers();
		}
	});
});
