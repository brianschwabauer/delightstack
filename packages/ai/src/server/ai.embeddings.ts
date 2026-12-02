import type { DatabaseServer } from '@delightstack/database';
import type { AiBroadcastChannel } from './ai.server.js';
import type {
	AiProcessingOptions,
	EmbeddingFieldConfig,
	EmbeddingStatus,
} from '../types/index.js';
import type { AiEmbeddingUpdatedMessage } from '../types/message.type.js';
import { DelightError } from '@delightstack/utilities';
import { createAiGateway, type AiGatewayClient } from './ai.gateway.js';
import { createAiError } from './ai.errors.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDatabaseServer = DatabaseServer<any>;

// ── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Schedule an alarm using "set only if earlier" strategy.
 * Ensures we never push an existing alarm further into the future.
 * Same pattern as packages/images/src/integration.ts
 */
async function scheduleAlarm(storage: DurableObjectStorage): Promise<void> {
	const now = Date.now();
	const existing = await storage.getAlarm();
	if (existing === null || existing > now) {
		await storage.setAlarm(now);
	}
}

/**
 * Simple synchronous hash for change detection.
 * Not cryptographic — just needs to detect when source text changes.
 * Uses djb2 algorithm for speed (called in afterCreate/afterUpdate hooks).
 */
function hashText(text: string): string {
	let hash = 5381;
	for (let i = 0; i < text.length; i++) {
		hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
	}
	// Include length to reduce collisions for short strings
	return `${(hash >>> 0).toString(36)}_${text.length}`;
}

/** Safely get a record by ID, returning null instead of throwing on 404 */
function tryGet(
	db: AnyDatabaseServer,
	entityType: string,
	id: string | number,
): Record<string, unknown> | null {
	try {
		return db.get(entityType, id as string) as Record<string, unknown>;
	} catch (err: unknown) {
		if ((err as { status?: number })?.status === 404) return null;
		throw err;
	}
}

/** Extract source text from a record using the field config */
function extractSourceText(
	record: Record<string, unknown>,
	config: EmbeddingFieldConfig,
): string {
	if (config.extractText) {
		return config.extractText(record);
	}
	const separator = config.separator ?? '\n';
	return config.source_fields
		.map((field) => {
			const value = record[field];
			if (value == null) return '';
			if (typeof value === 'string') return value;
			if (Array.isArray(value)) return value.join(', ');
			return String(value);
		})
		.filter(Boolean)
		.join(separator);
}

/**
 * Validate that an entity type is in the configured fields whitelist.
 * Prevents SQL injection by only allowing known table names.
 */
function validateEntityType(
	entityType: string,
	fieldConfigs: Map<string, EmbeddingFieldConfig>,
): void {
	if (!fieldConfigs.has(entityType)) {
		throw DelightError.badRequest(`Unknown entity type '${entityType}'`, {
			code: 'UNKNOWN_ENTITY_TYPE',
			detail: JSON.stringify({
				entity_type: entityType,
				allowed: [...fieldConfigs.keys()],
			}),
		});
	}
}

// ── Types ───────────────────────────────────────────────────────────────────

interface EmbeddingRecord {
	id: string | number;
	embedding_status: EmbeddingStatus | null;
	embedding_error: string | null;
	embedding_model: string | null;
	_embedding_source: string | null;
	[key: string]: unknown;
}

// ── Factory ─────────────────────────────────────────────────────────────────

/**
 * Factory function for AI embedding processing integrated with @delightstack/database.
 * Follows the same alarm-based async pattern as imageProcessing() from @delightstack/images.
 *
 * Usage in a Durable Object:
 *   const embeddings = aiEmbeddings(db, {
 *     ai: () => env.AI,
 *     storage: this.ctx.storage,
 *     fields: [
 *       { entity_type: 'article', source_fields: ['title', 'body'] },
 *       { entity_type: 'product', source_fields: ['name', 'description'] },
 *     ],
 *   });
 *
 *   // After create/update:
 *   await embeddings.scheduleIfChanged('article', article.id, article);
 *
 *   // In the DO alarm handler:
 *   async alarm() { await embeddings.processAlarm(); }
 */
export function aiEmbeddings(
	db: AnyDatabaseServer,
	options: AiProcessingOptions & {
		fields: EmbeddingFieldConfig[];
		storage: DurableObjectStorage;
		ws?: () => AiBroadcastChannel | undefined;
		/** Pre-built gateway client (shared with aiProcessing to avoid duplicate instances) */
		gateway_client?: AiGatewayClient;
	},
) {
	const storage = options.storage;
	const embeddingModel = options.embedding_model ?? '@cf/baai/bge-base-en-v1.5';
	const MAX_RETRIES = options.max_retries ?? 5;
	const BATCH_SIZE = 10;
	/** Most texts sent in one embed call (the Workers AI embedding models' batch cap) */
	const MAX_EMBED_INPUTS = 100;
	const fieldConfigs = new Map(options.fields.map((f) => [f.entity_type, f]));

	// In-memory retry tracker — survives across alarm cycles within the same DO instance.
	// Keyed by `${entityType}:${id}`, stores retry count.
	const retryTracker = new Map<string, number>();

	/** Get the retry key for a record */
	function retryKey(entityType: string, id: string | number): string {
		return `${entityType}:${id}`;
	}

	/** Broadcast embedding status change via WebSocket if available */
	function broadcastEmbeddingUpdate(
		entity_type: string,
		id: string | number,
		embedding_status: string,
	): void {
		const ws = options.ws?.();
		if (!ws) return;
		ws.broadcast({
			event: 'ai:embedding:updated',
			entity_type,
			id,
			embedding_status,
		} satisfies AiEmbeddingUpdatedMessage);
	}

	/** Get the gateway client — uses shared instance if provided, otherwise creates lazily */
	let _ownGateway: AiGatewayClient | null = null;
	function getGateway(): AiGatewayClient {
		if (options.gateway_client) return options.gateway_client;
		if (!_ownGateway) {
			_ownGateway = createAiGateway({
				ai: options.ai(),
				gateway: options.gateway,
			});
		}
		return _ownGateway;
	}

	return {
		/**
		 * Check if an entity's embedding source text has changed.
		 * If so, mark it as pending and schedule an alarm.
		 * Call this in afterCreate/afterUpdate hooks.
		 */
		async scheduleIfChanged(
			entity_type: string,
			id: string | number,
			data: Record<string, unknown>,
		): Promise<void> {
			const config = fieldConfigs.get(entity_type);
			if (!config) return;

			const sourceText = extractSourceText(data, config);
			if (!sourceText.trim()) return;

			const newHash = hashText(sourceText);
			const existingHash = data._embedding_source as string | null;

			// Skip if the source text hasn't changed
			if (existingHash === newHash) return;

			db.update(
				entity_type,
				id as string,
				{
					embedding_status: 'pending',
					_embedding_source: newHash,
					embedding_error: null,
				} as any,
			);

			await scheduleAlarm(storage);
		},

		/**
		 * Process pending embedding jobs. Called from the DO's alarm handler.
		 *
		 * Processes up to BATCH_SIZE records per alarm cycle:
		 * 1. Fetches 'pending' records and marks them as 'processing' atomically
		 * 2. Generates embeddings via Workers AI
		 * 3. Updates records with the embedding vector
		 * 4. Reschedules alarm if more pending
		 *
		 * Handles stuck 'processing' records and retries failed ones.
		 */
		async processAlarm(): Promise<void> {
			const gateway = getGateway();

			// Collect all entity types that have embedding configs
			const entityTypes = [...fieldConfigs.keys()];
			let totalPending = 0;

			/** One record whose source text goes into this run's embed call */
			interface EmbedJob {
				entity_type: string;
				config: EmbeddingFieldConfig;
				record: EmbeddingRecord;
				key: string;
				text: string;
			}
			const jobs: EmbedJob[] = [];

			function failJob(job: EmbedJob, error: unknown): void {
				const retries = (retryTracker.get(job.key) ?? 0) + 1;
				retryTracker.set(job.key, retries);
				const errorMessage = error instanceof Error ? error.message : 'Unknown error';

				const newStatus = retries >= MAX_RETRIES ? 'failed' : 'pending';
				db.update(
					job.entity_type,
					job.record.id as string,
					{
						embedding_status: newStatus,
						embedding_error: errorMessage,
					} as any,
				);
				if (newStatus === 'failed') {
					retryTracker.delete(job.key);
					broadcastEmbeddingUpdate(job.entity_type, job.record.id, 'failed');
				}
			}

			/** One embed call; throws unless it returns a vector per input */
			async function embedTexts(input: string[]): Promise<number[][]> {
				const { vectors } = await gateway.embed({ input, model: embeddingModel });
				if (vectors.length !== input.length) {
					throw createAiError('EMBEDDING_FAILED', {
						message: `Expected ${input.length} embedding vectors, got ${vectors.length}`,
					});
				}
				return vectors;
			}

			for (const entityType of entityTypes) {
				const config = fieldConfigs.get(entityType)!;

				// Entity type is from developer-configured fieldConfigs (validated at init),
				// but we still validate to be safe against any dynamic usage
				validateEntityType(entityType, fieldConfigs);

				// Fetch pending records
				const pending = db.exec(
					`SELECT * FROM ${entityType} WHERE embedding_status = 'pending' LIMIT ?`,
					BATCH_SIZE,
				) as unknown as EmbeddingRecord[];

				if (!pending.length) {
					// Check for stuck 'processing' records
					const stuck = db.exec(
						`SELECT * FROM ${entityType} WHERE embedding_status = 'processing' LIMIT 5`,
					) as unknown as EmbeddingRecord[];

					for (const record of stuck) {
						const key = retryKey(entityType, record.id);
						const retries = (retryTracker.get(key) ?? 0) + 1;
						retryTracker.set(key, retries);

						if (retries > MAX_RETRIES) {
							db.update(
								entityType,
								record.id as string,
								{
									embedding_status: 'failed',
									embedding_error: 'Max retries exceeded (stuck processing)',
								} as any,
							);
							retryTracker.delete(key);
							broadcastEmbeddingUpdate(entityType, record.id, 'failed');
						} else {
							db.update(
								entityType,
								record.id as string,
								{
									embedding_status: 'pending',
									embedding_error: null,
								} as any,
							);
							totalPending++;
						}
					}
					continue;
				}

				// Mark all selected records as 'processing' before starting work,
				// so a concurrent alarm cycle won't pick them up again
				const pendingIds = pending.map((r) => r.id);
				const placeholders = pendingIds.map(() => '?').join(',');
				db.exec(
					`UPDATE ${entityType} SET embedding_status = 'processing' WHERE id IN (${placeholders})`,
					...pendingIds,
				);

				for (const record of pending) {
					const key = retryKey(entityType, record.id);
					let text: string;
					try {
						text = extractSourceText(record as Record<string, unknown>, config);
					} catch (error: unknown) {
						failJob({ entity_type: entityType, config, record, key, text: '' }, error);
						continue;
					}
					if (!text.trim()) {
						db.update(
							entityType,
							record.id as string,
							{
								embedding_status: 'embedded',
								embedding: null,
								embedding_model: null,
								embedding_error: null,
							} as any,
						);
						retryTracker.delete(key);
						continue;
					}
					jobs.push({ entity_type: entityType, config, record, key, text });
				}
			}

			// One embed call per run (split only past the model's batch cap)
			for (let start = 0; start < jobs.length; start += MAX_EMBED_INPUTS) {
				const batch = jobs.slice(start, start + MAX_EMBED_INPUTS);
				// null marks a record whose own call failed and was already charged
				let vectors: (number[] | null)[];
				try {
					vectors = await embedTexts(batch.map((job) => job.text));
				} catch (error: unknown) {
					if (batch.length === 1) {
						failJob(batch[0], error);
						continue;
					}
					// One bad input fails the whole call. Embed each record on its
					// own so only the one that actually fails is charged a retry.
					vectors = [];
					for (const job of batch) {
						try {
							vectors.push((await embedTexts([job.text]))[0]);
						} catch (single_error: unknown) {
							failJob(job, single_error);
							vectors.push(null);
						}
					}
				}

				batch.forEach((job, index) => {
					if (vectors[index] === null) return;
					try {
						const vector = vectors[index];
						if (!vector) {
							throw createAiError('EMBEDDING_FAILED', {
								message: 'No embedding vector returned',
							});
						}

						// Re-read the raw row the same way the job did: db.get() parses
						// JSON and boolean columns, so its text would never match.
						const current = db.exec(
							`SELECT * FROM ${job.entity_type} WHERE id = ? LIMIT 1`,
							job.record.id,
						)[0] as Record<string, unknown> | undefined;
						// Deleted during processing
						if (!current) {
							retryTracker.delete(job.key);
							return;
						}

						// The text changed while the request was in flight: this
						// vector describes the old text. Leave the record pending
						// so the next run embeds what it says now.
						const current_hash = hashText(extractSourceText(current, job.config));
						if (current_hash !== hashText(job.text)) {
							db.update(
								job.entity_type,
								job.record.id as string,
								{
									embedding_status: 'pending',
									_embedding_source: current_hash,
								} as any,
							);
							return;
						}

						// Update record with embedding
						db.update(
							job.entity_type,
							job.record.id as string,
							{
								embedding: vector,
								embedding_status: 'embedded',
								embedding_model: embeddingModel,
								embedding_error: null,
							} as any,
						);
						retryTracker.delete(job.key);
						broadcastEmbeddingUpdate(job.entity_type, job.record.id, 'embedded');
					} catch (error: unknown) {
						failJob(job, error);
					}
				});
			}

			// Count remaining pending
			for (const entityType of entityTypes) {
				const remaining = db.exec(
					`SELECT COUNT(*) as count FROM ${entityType} WHERE embedding_status = 'pending'`,
				) as unknown as { count: number }[];
				totalPending += remaining[0]?.count ?? 0;
			}

			// Reschedule if more pending
			if (totalPending > 0) {
				await scheduleAlarm(storage);
			}
		},

		/**
		 * Force re-embed a specific record. Resets to pending and schedules alarm.
		 */
		async reembed(entity_type: string, id: string | number): Promise<void> {
			validateEntityType(entity_type, fieldConfigs);

			const record = tryGet(db, entity_type, id);
			if (!record) return;

			const config = fieldConfigs.get(entity_type)!;
			const sourceText = extractSourceText(record, config);
			const newHash = sourceText.trim() ? hashText(sourceText) : null;

			// Reset retry counter
			retryTracker.delete(retryKey(entity_type, id));

			db.update(
				entity_type,
				id as string,
				{
					embedding_status: 'pending',
					embedding_error: null,
					_embedding_source: newHash,
				} as any,
			);

			await scheduleAlarm(storage);
		},

		/**
		 * Bulk embed all records that don't have embeddings yet.
		 * Useful for backfilling after adding AI to an existing table.
		 */
		async backfill(entity_type: string): Promise<{ processed: number; failed: number }> {
			validateEntityType(entity_type, fieldConfigs);

			const config = fieldConfigs.get(entity_type)!;

			// Fetch full records in one query to avoid N+1
			const unembedded = db.exec(
				`SELECT * FROM ${entity_type} WHERE embedding_status IS NULL`,
			) as unknown as EmbeddingRecord[];

			let processed = 0;
			let failed = 0;
			let pendingCount = 0;

			for (const record of unembedded) {
				const sourceText = extractSourceText(record as Record<string, unknown>, config);

				// Records with no source text get marked as embedded (nothing to embed)
				if (!sourceText.trim()) {
					try {
						db.update(
							entity_type,
							record.id as string,
							{
								embedding_status: 'embedded',
								embedding: null,
								embedding_model: null,
								embedding_error: null,
							} as any,
						);
						processed++;
					} catch {
						failed++;
					}
					continue;
				}

				try {
					const hash = hashText(sourceText);
					db.update(
						entity_type,
						record.id as string,
						{
							embedding_status: 'pending',
							_embedding_source: hash,
							embedding_error: null,
						} as any,
					);
					processed++;
					pendingCount++;
				} catch {
					failed++;
				}
			}

			// Schedule alarm only if records were set to pending
			if (pendingCount > 0) {
				await scheduleAlarm(storage);
			}

			return { processed, failed };
		},
	};
}
