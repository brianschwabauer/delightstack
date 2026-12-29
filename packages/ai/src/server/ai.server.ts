import type { Database, DatabaseServer } from '@delightstack/database';
import type { WebsocketMessage } from '@delightstack/websocket/types';
import { DelightError } from '@delightstack/utilities';

type AnyDatabaseServer = DatabaseServer<Record<string, Database.Table>>;
import type {
	AiProcessingOptions,
	CompletionOptions,
	CompletionResult,
	StreamChunk,
	EmbeddingOptions,
	EmbeddingResult,
	AiErrorCode,
} from '../types/index.js';
import type {
	AiStreamChunkMessage,
	AiStreamErrorMessage,
} from '../types/message.type.js';
import { createAiGateway, type AiGatewayClient } from './ai.gateway.js';
import { aiEmbeddings } from './ai.embeddings.js';
import { createAiError } from './ai.errors.js';

// ── Types ───────────────────────────────────────────────────────────────────

/**
 * The slice of the WebSocket server the AI integration needs. Satisfied by
 * `WebsocketServer` itself or by a Durable Object stub for it — so the DO
 * subclass can pass `() => env.WS.get(...)` directly, without casting.
 */
export interface AiBroadcastChannel {
	broadcast(message: WebsocketMessage): void | Promise<void>;
	/** Send to every connection of one user. */
	sendToUser(user_id: string, message: WebsocketMessage): unknown;
}

export interface AiServerOptions extends AiProcessingOptions {
	/**
	 * WebSocket server for broadcasting stream chunks.
	 * Required for resumable streaming via streamToClient().
	 */
	ws?: () => AiBroadcastChannel | undefined;
}

/** In-memory buffer for a streaming response, enabling resumability */
interface StreamBuffer {
	stream_id: string;
	/** The user who started the stream; null for streams started by server code */
	user_id: string | null;
	accumulated: string;
	done: boolean;
	cancelled: boolean;
	abort: (() => void) | null;
	created_at: number;
}

export interface AiServer {
	/** Non-streaming chat completion */
	complete(options: CompletionOptions): Promise<CompletionResult>;
	/** Streaming chat completion (returns async iterable of chunks) */
	stream(options: CompletionOptions): AsyncGenerator<StreamChunk, void, unknown> & {
		stream_id: string;
		abort: () => void;
	};
	/** Generate embeddings directly */
	embed(options: EmbeddingOptions): Promise<EmbeddingResult>;
	/** Get gateway URL for provider SDK integration (e.g. for OpenAI or Anthropic SDK) */
	getProviderUrl(provider: string): Promise<string>;
	/** The underlying AI Gateway client */
	gateway: AiGatewayClient;

	/**
	 * Stream a completion over WebSocket. With `options.user_id` (the stream's
	 * owner) the chunks go to that user's connections only; without one
	 * (server code streaming to everyone) they go to the whole room.
	 * Buffers chunks in memory for resumability.
	 * Returns the stream_id for client-side tracking.
	 */
	streamToClient(options: CompletionOptions): Promise<{ stream_id: string }>;
	/**
	 * Resume a previously interrupted stream from a given offset.
	 * Returns the replay message to send back to the requesting client.
	 *
	 * Pass the requesting user's ID (null when anonymous): a stream that has
	 * an owner can only be resumed by that owner, anyone else gets a 403
	 * DelightError. Omit it only for trusted server-side calls.
	 */
	resumeStream(
		stream_id: string,
		last_offset: number,
		user_id?: string | null,
	): AiStreamChunkMessage | null;
	/**
	 * Cancel an active stream. The same ownership rule as `resumeStream`
	 * applies to `user_id`.
	 */
	cancelStream(stream_id: string, user_id?: string | null): void;

	/** Check if entity needs re-embedding and schedule if so */
	scheduleIfChanged(
		entity_type: string,
		id: string | number,
		data: Record<string, unknown>,
	): Promise<void>;
	/** Process pending embedding jobs (call from DO alarm handler) */
	processAlarm(): Promise<void>;
	/** Force re-embed a specific record */
	reembed(entity_type: string, id: string | number): Promise<void>;
	/** Backfill embeddings for all un-embedded records of an entity type */
	backfill(entity_type: string): Promise<{ processed: number; failed: number }>;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

/** TTL for completed stream buffers (5 minutes) */
const BUFFER_TTL = 5 * 60 * 1000;

/** TTL for active stream buffers — safety net for hung streams (30 minutes) */
const ACTIVE_BUFFER_TTL = 30 * 60 * 1000;

/** Maximum number of stream buffers to keep in memory */
const MAX_BUFFERS = 100;

/**
 * Refuse a caller who is not the stream's owner. `undefined` is a trusted
 * server-side call; `null` is an anonymous caller.
 */
function assertStreamOwner(
	buffer: StreamBuffer,
	user_id: string | null | undefined,
): void {
	if (user_id === undefined || buffer.user_id === null) return;
	if (user_id !== buffer.user_id) {
		throw DelightError.forbidden('Only the user who started this stream can use it', {
			code: 'STREAM_FORBIDDEN',
		});
	}
}

// ── Factory ─────────────────────────────────────────────────────────────────

/**
 * Factory function for AI capabilities integrated with @delightstack/database.
 *
 * This is the main entry point for the AI package on the server. It composes
 * the AI Gateway client and embedding processing into a single interface.
 *
 * Usage:
 *   const ai = aiProcessing(db, {
 *     ai: () => env.AI,
 *     gateway: 'my-gateway',
 *     ws: () => this.ws,
 *     fields: [
 *       { entity_type: 'article', source_fields: ['title', 'body'] },
 *     ],
 *   });
 *
 *   // Chat completion
 *   const result = await ai.complete({ messages: [...], model: 'gpt-4o' });
 *
 *   // Streaming (via WebSocket for resumability)
 *   const { stream_id } = await ai.streamToClient({ messages: [...], model: 'gpt-4o' });
 *
 *   // Embedding jobs run on the database's alarm: aiProcessing() registers its
 *   // handler with db.registerAlarm(), so there's no alarm() to write.
 */
export function aiProcessing(db: AnyDatabaseServer, options: AiServerOptions): AiServer {
	// Lazy gateway creation — AI binding may not be available at construction time
	let _gateway: AiGatewayClient | null = null;
	function getGateway(): AiGatewayClient {
		if (!_gateway) {
			_gateway = createAiGateway({
				ai: options.ai(),
				gateway: options.gateway,
			});
		}
		return _gateway;
	}

	// Only create embeddings processor when fields are provided.
	// Pass gateway_client getter so embeddings shares our gateway instance.
	const embeddings = options.fields?.length
		? aiEmbeddings(db, {
				...options,
				fields: options.fields,
				ws: options.ws,
				get gateway_client() {
					return getGateway();
				},
			})
		: null;

	// In-memory stream buffers for resumability
	const streamBuffers = new Map<string, StreamBuffer>();

	/** Clean up expired and excess stream buffers */
	function cleanBuffers(): void {
		const now = Date.now();
		for (const [id, buffer] of streamBuffers) {
			if (buffer.done && now - buffer.created_at > BUFFER_TTL) {
				streamBuffers.delete(id);
			} else if (!buffer.done && now - buffer.created_at > ACTIVE_BUFFER_TTL) {
				// Safety net: abort and clean hung streams
				if (buffer.abort) buffer.abort();
				streamBuffers.delete(id);
			}
		}
		// Safety cap: evict oldest buffers (done first, then active) when over limit
		if (streamBuffers.size > MAX_BUFFERS) {
			const entries = [...streamBuffers.entries()].sort(([, a], [, b]) => {
				// Sort done buffers before active ones, then by age
				if (a.done !== b.done) return a.done ? -1 : 1;
				return a.created_at - b.created_at;
			});
			for (const [id, buf] of entries.slice(0, streamBuffers.size - MAX_BUFFERS)) {
				if (buf.abort) buf.abort();
				streamBuffers.delete(id);
			}
		}
	}

	// Periodic cleanup interval (every 60s) to catch abandoned streams
	let cleanupInterval: ReturnType<typeof setInterval> | null = null;
	function ensureCleanupInterval(): void {
		if (cleanupInterval) return;
		cleanupInterval = setInterval(() => {
			cleanBuffers();
			// Stop interval when no buffers remain
			if (streamBuffers.size === 0 && cleanupInterval) {
				clearInterval(cleanupInterval);
				cleanupInterval = null;
			}
		}, 60_000);
	}

	const server: AiServer = {
		// ── Gateway pass-through ────────────────────────────────────────────

		complete: (opts) => getGateway().complete(opts),
		stream: (opts) => getGateway().stream(opts),
		embed: (opts) => getGateway().embed(opts),
		getProviderUrl: (provider) => getGateway().getProviderUrl(provider),
		get gateway() {
			return getGateway();
		},

		// ── Resumable streaming via WebSocket ───────────────────────────────

		async streamToClient(opts: CompletionOptions): Promise<{ stream_id: string }> {
			const ws = options.ws?.();
			if (!ws) {
				throw createAiError('INTERNAL_ERROR', {
					message: 'WebSocket server not available',
				});
			}

			const streamGen = getGateway().stream(opts);
			const { stream_id, abort } = streamGen;

			// Create buffer
			const buffer: StreamBuffer = {
				stream_id,
				user_id: opts.user_id ?? null,
				accumulated: '',
				done: false,
				cancelled: false,
				abort,
				created_at: Date.now(),
			};
			streamBuffers.set(stream_id, buffer);
			ensureCleanupInterval();

			// The prompt and the reply are the owner's: nobody else in the room
			// sees them. A stream with no owner was started for everyone.
			const owner = buffer.user_id;
			const emit = (message: WebsocketMessage) =>
				owner ? ws.sendToUser(owner, message) : ws.broadcast(message);

			// Process stream in the background (non-blocking).
			(async () => {
				try {
					for await (const chunk of streamGen) {
						// Cancelled: stop relaying at once, even if the provider
						// already produced more
						if (buffer.cancelled) break;
						const offset = buffer.accumulated.length;
						buffer.accumulated = chunk.accumulated;

						// Only send delta per chunk; send metadata on final chunk
						if (chunk.done) {
							emit({
								event: 'ai:stream:chunk',
								stream_id,
								delta: chunk.delta,
								offset,
								done: true,
								usage: chunk.usage,
								finish_reason: chunk.finish_reason,
								tool_calls: chunk.tool_calls,
							} satisfies AiStreamChunkMessage);
						} else if (chunk.tool_calls?.length) {
							emit({
								event: 'ai:stream:chunk',
								stream_id,
								delta: chunk.delta,
								offset,
								done: false,
								tool_calls: chunk.tool_calls,
							} satisfies AiStreamChunkMessage);
						} else {
							emit({
								event: 'ai:stream:chunk',
								stream_id,
								delta: chunk.delta,
								offset,
								done: false,
							} satisfies AiStreamChunkMessage);
						}

						if (chunk.done) {
							buffer.done = true;
							buffer.abort = null;
						}
					}
				} catch (error: unknown) {
					if (!buffer.cancelled) {
						// A DelightError already carries a message meant for the
						// browser. Anything else (a Workers AI model throwing, say)
						// can hold account details, so it goes to the log only.
						let err: DelightError;
						if (DelightError.is(error)) {
							err = error;
						} else {
							console.error('[@delightstack/ai] Stream failed:', error);
							err = createAiError('STREAM_INTERRUPTED');
						}

						emit({
							event: 'ai:stream:error',
							stream_id,
							message: err.message,
							code: (err.code as AiErrorCode | undefined) ?? 'STREAM_INTERRUPTED',
						} satisfies AiStreamErrorMessage);
					}
				}

				buffer.done = true;
				buffer.abort = null;

				if (buffer.cancelled) {
					// Cancelled streams complete cleanly — no error broadcast
					emit({
						event: 'ai:stream:chunk',
						stream_id,
						delta: '',
						offset: buffer.accumulated.length,
						done: true,
						finish_reason: 'stop',
					} satisfies AiStreamChunkMessage);
				}

				// Schedule cleanup
				setTimeout(() => cleanBuffers(), BUFFER_TTL);
			})();

			return { stream_id };
		},

		resumeStream(
			stream_id: string,
			last_offset: number,
			user_id?: string | null,
		): AiStreamChunkMessage | null {
			const buffer = streamBuffers.get(stream_id);
			if (!buffer) return null;
			assertStreamOwner(buffer, user_id);

			// Replay missed content from the buffer, placed by offset like any
			// live chunk
			const missed = buffer.accumulated.slice(last_offset);
			if (missed) {
				return {
					event: 'ai:stream:chunk',
					stream_id,
					delta: missed,
					offset: last_offset,
					done: buffer.done,
				};
			} else if (buffer.done) {
				// Stream completed while disconnected — send final signal
				return {
					event: 'ai:stream:chunk',
					stream_id,
					delta: '',
					offset: buffer.accumulated.length,
					done: true,
				};
			}

			// Stream is still live and client is caught up — new chunks arrive via broadcast
			return null;
		},

		cancelStream(stream_id: string, user_id?: string | null): void {
			const buffer = streamBuffers.get(stream_id);
			if (buffer) assertStreamOwner(buffer, user_id);
			if (buffer?.abort) {
				buffer.cancelled = true;
				buffer.abort();
				buffer.done = true;
				buffer.abort = null;
			}
		},

		// ── Embedding pass-through ──────────────────────────────────────────

		scheduleIfChanged: embeddings
			? (et, id, data) => embeddings.scheduleIfChanged(et, id, data)
			: () => Promise.resolve(),
		processAlarm: embeddings ? () => embeddings.processAlarm() : () => Promise.resolve(),
		reembed: embeddings
			? (et, id) => embeddings.reembed(et, id)
			: () => Promise.resolve(),
		backfill: embeddings
			? (et) => embeddings.backfill(et)
			: () => Promise.resolve({ processed: 0, failed: 0 }),
	};

	// Self-register with the DO's alarm registry so the subclass doesn't have
	// to hand-write an alarm() fan-out (the optional call tolerates mock DBs).
	db.registerAlarm?.('ai', () => server.processAlarm());

	return server;
}
