import { DelightError, generateTimestampID } from '@delightstack/utilities';
import type {
	CompletionOptions,
	CompletionResult,
	StreamChunk,
	EmbeddingOptions,
	EmbeddingResult,
	TokenUsage,
	ConversationMessage,
	ToolCall,
} from '../types/index.js';
import { createAiError } from './ai.errors.js';

// ── Types ───────────────────────────────────────────────────────────────────

export interface AiGatewayOptions {
	/** Cloudflare AI binding */
	ai: Ai;
	/** AI Gateway name. When set, requests are proxied through the gateway. */
	gateway?: string;
}

export interface AiGatewayClient {
	/** Non-streaming chat completion */
	complete(options: CompletionOptions): Promise<CompletionResult>;
	/** Streaming chat completion. Returns an async iterable of chunks. */
	stream(options: CompletionOptions): AsyncGenerator<StreamChunk, void, unknown> & {
		stream_id: string;
		abort: () => void;
	};
	/** Generate embeddings */
	embed(options: EmbeddingOptions): Promise<EmbeddingResult>;
	/** Get the gateway base URL for a specific provider's SDK */
	getProviderUrl(provider: string): Promise<string>;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

/** Build the messages array with optional system prompt prepended */
function buildMessages(options: CompletionOptions): ConversationMessage[] {
	const messages = [...options.messages];
	if (options.system && !messages.some((m) => m.role === 'system')) {
		messages.unshift({ role: 'system', content: options.system });
	}
	return messages;
}

/** Parse an SSE line into a data string, or null if not a data line */
function parseSSELine(line: string): string | null {
	if (line.startsWith('data: ')) return line.slice(6);
	return null;
}

/** Throw if an abort signal has already been triggered */
function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw createAiError('STREAM_INTERRUPTED', { message: 'Request was aborted' });
	}
}

/**
 * Turn a failed provider response into an AI error with a fixed message. The
 * provider's status and body go to the server log only: a 401 for a bad key,
 * with account details in its text, must not reach the browser.
 */
async function providerError(response: Response) {
	const body = await response.text().catch(() => '');
	console.error(`[@delightstack/ai] AI provider answered ${response.status}: ${body}`);
	if (response.status === 429) return createAiError('RATE_LIMITED');
	if (response.status === 404) return createAiError('MODEL_NOT_FOUND');
	return createAiError('PROVIDER_ERROR');
}

/**
 * The error a failed Workers AI call becomes. A model throws plain errors
 * whose text can name the account or its quota, so that text goes to the
 * server log only. A DelightError (an abort we raised) passes through.
 */
function workersAiError(error: unknown, signal?: AbortSignal): DelightError {
	if (DelightError.is(error)) return error;
	if (signal?.aborted) {
		return createAiError('STREAM_INTERRUPTED', { message: 'Request was aborted' });
	}
	console.error('[@delightstack/ai] Workers AI model failed:', error);
	return createAiError('PROVIDER_ERROR');
}

const FINISH_REASONS = new Set(['stop', 'length', 'tool_calls', 'content_filter']);

/**
 * Workers AI returns tool calls either OpenAI-shaped (`{ id, type, function }`)
 * or in the older `{ name, arguments }` form with object arguments.
 */
function workersAiToolCalls(raw: unknown): ToolCall[] | undefined {
	if (!Array.isArray(raw) || !raw.length) return undefined;
	return raw.map((call: Record<string, unknown>, index): ToolCall => {
		const fn = (call.function as Record<string, unknown> | undefined) ?? call;
		const args = fn.arguments;
		return {
			id: typeof call.id === 'string' ? call.id : `call_${index}`,
			type: 'function',
			function: {
				name: typeof fn.name === 'string' ? fn.name : '',
				arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}),
			},
		};
	});
}

/** Workers AI usage, filling whatever the model leaves out */
function workersAiUsage(raw: unknown): TokenUsage {
	const usage = (raw ?? {}) as Partial<TokenUsage>;
	const prompt_tokens = usage.prompt_tokens ?? 0;
	const completion_tokens = usage.completion_tokens ?? 0;
	return {
		prompt_tokens,
		completion_tokens,
		total_tokens: usage.total_tokens ?? prompt_tokens + completion_tokens,
	};
}

/**
 * Settle with `promise`, or reject as soon as `signal` aborts. A response
 * that arrives after the abort has its body cancelled so the provider stops
 * sending.
 */
function raceAbort(promise: Promise<Response>, signal?: AbortSignal): Promise<Response> {
	if (!signal) return promise;
	return new Promise((resolve, reject) => {
		const onAbort = () => {
			reject(createAiError('STREAM_INTERRUPTED', { message: 'Request was aborted' }));
			promise.then((response) => response.body?.cancel().catch(() => {})).catch(() => {});
		};
		if (signal.aborted) return onAbort();
		signal.addEventListener('abort', onAbort, { once: true });
		promise.then(
			(response) => {
				signal.removeEventListener('abort', onAbort);
				resolve(response);
			},
			(error: unknown) => {
				signal.removeEventListener('abort', onAbort);
				reject(error);
			},
		);
	});
}

// ── Factory ─────────────────────────────────────────────────────────────────

/**
 * Create an AI Gateway client that wraps the Cloudflare AI binding.
 *
 * Supports Workers AI models directly and external providers (OpenAI,
 * Anthropic, etc.) via AI Gateway's unified `/compat/chat/completions`
 * endpoint. Dynamic routing models use the `dynamic/` prefix.
 *
 * Usage:
 *   const gateway = createAiGateway({ ai: env.AI, gateway: 'my-gateway' });
 *
 *   // Non-streaming
 *   const result = await gateway.complete({ messages: [...], model: 'gpt-4o' });
 *
 *   // Streaming
 *   for await (const chunk of gateway.stream({ messages: [...], model: 'gpt-4o' })) {
 *     console.log(chunk.delta);
 *   }
 *
 *   // Embeddings
 *   const embedding = await gateway.embed({ input: 'hello world' });
 *
 *   // Get URL for external SDK
 *   const baseUrl = await gateway.getProviderUrl('openai');
 *   const openai = new OpenAI({ apiKey: env.OPENAI_KEY, baseURL: baseUrl });
 */
export function createAiGateway(options: AiGatewayOptions): AiGatewayClient {
	const { ai, gateway } = options;

	function getGateway() {
		if (!gateway) return null;
		return ai.gateway(gateway);
	}

	/**
	 * Build the request body in OpenAI-compatible format.
	 * This is the format accepted by the AI Gateway `/compat/chat/completions` endpoint.
	 */
	function buildRequestBody(
		opts: CompletionOptions,
		streaming: boolean,
	): Record<string, unknown> {
		const body: Record<string, unknown> = {
			model: opts.model,
			messages: buildMessages(opts),
			stream: streaming,
		};
		if (opts.max_tokens != null) body.max_tokens = opts.max_tokens;
		if (opts.temperature != null) body.temperature = opts.temperature;
		if (opts.top_p != null) body.top_p = opts.top_p;
		if (opts.tools?.length) body.tools = opts.tools;
		if (opts.response_format) body.response_format = opts.response_format;
		if (opts.user_id) body.user = opts.user_id;
		if (opts.metadata) body.metadata = opts.metadata;
		return body;
	}

	/** Build Workers AI run options from CompletionOptions */
	function buildWorkersAiBody(opts: CompletionOptions): Record<string, unknown> {
		const body: Record<string, unknown> = {
			messages: buildMessages(opts).map((m) => {
				const msg: Record<string, unknown> = { role: m.role, content: m.content };
				if (m.tool_call_id) msg.tool_call_id = m.tool_call_id;
				if (m.tool_calls?.length) msg.tool_calls = m.tool_calls;
				return msg;
			}),
		};
		if (opts.max_tokens != null) body.max_tokens = opts.max_tokens;
		if (opts.temperature != null) body.temperature = opts.temperature;
		if (opts.top_p != null) body.top_p = opts.top_p;
		if (opts.tools?.length) body.tools = opts.tools;
		if (opts.response_format) body.response_format = opts.response_format;
		return body;
	}

	/**
	 * Make a request through the AI Gateway's unified compat endpoint.
	 *
	 * NOTE: The `query` field in Cloudflare's `gw.run()` binding is the
	 * request body, not URL query params. This is Cloudflare's naming convention.
	 */
	async function gatewayFetch(
		opts: CompletionOptions,
		streaming: boolean,
	): Promise<Response> {
		throwIfAborted(opts.signal);

		const gw = getGateway();
		if (!gw) {
			throw createAiError('GATEWAY_ERROR', { message: 'No gateway configured' });
		}

		const body = buildRequestBody(opts, streaming);

		// The gateway binding takes no AbortSignal, so an abort stops the
		// wait here and cancels the response body instead.
		return raceAbort(
			gw.run({
				provider: 'compat',
				endpoint: 'chat/completions',
				headers: { 'Content-Type': 'application/json' },
				query: body as Record<string, string>,
			}) as unknown as Promise<Response>,
			opts.signal,
		);
	}

	/**
	 * Check if a model is a Workers AI model (prefixed with @cf/).
	 * Workers AI models are run directly via env.AI.run() rather than
	 * going through the gateway compat endpoint.
	 */
	function isWorkersAiModel(model: string): boolean {
		return model.startsWith('@cf/');
	}

	return {
		async complete(opts: CompletionOptions): Promise<CompletionResult> {
			// Workers AI models can be called directly
			if (isWorkersAiModel(opts.model)) {
				throwIfAborted(opts.signal);

				const result = (await ai
					.run(opts.model as Parameters<Ai['run']>[0], buildWorkersAiBody(opts), {
						...(gateway ? { gateway: { id: gateway } } : {}),
						signal: opts.signal,
					})
					.catch((error: unknown) => {
						throw workersAiError(error, opts.signal);
					})) as Record<string, unknown>;

				// Most models answer `{ response, tool_calls, usage }`; some answer
				// OpenAI-shaped `choices`.
				const choice = (result.choices as Record<string, unknown>[] | undefined)?.[0];
				const message = choice?.message as Record<string, unknown> | undefined;
				const tool_calls = workersAiToolCalls(result.tool_calls ?? message?.tool_calls);
				const content =
					typeof result.response === 'string'
						? result.response
						: typeof message?.content === 'string'
							? message.content
							: '';
				const reported = choice?.finish_reason;

				return {
					content,
					finish_reason:
						typeof reported === 'string' && FINISH_REASONS.has(reported)
							? (reported as CompletionResult['finish_reason'])
							: tool_calls?.length
								? 'tool_calls'
								: 'stop',
					tool_calls,
					usage: workersAiUsage(result.usage),
					model: opts.model,
					log_id: ai.aiGatewayLogId ?? undefined,
				};
			}

			// External models via gateway compat endpoint
			const response = await gatewayFetch(opts, false);

			if (!response.ok) throw await providerError(response);

			const json = (await response.json()) as Record<string, unknown>;
			const choice = (json.choices as Record<string, unknown>[])?.[0] ?? {};
			const message = choice.message as Record<string, unknown> | undefined;
			const usage = json.usage as TokenUsage | undefined;

			return {
				content: (message?.content as string) ?? '',
				finish_reason:
					(choice.finish_reason as CompletionResult['finish_reason']) ?? 'stop',
				tool_calls: message?.tool_calls as CompletionResult['tool_calls'],
				usage: usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
				model: (json.model as string) ?? opts.model,
				log_id: response.headers.get('cf-aig-log-id') ?? undefined,
			};
		},

		stream(opts: CompletionOptions) {
			const stream_id = generateTimestampID();
			const controller = new AbortController();
			// Aborts on the caller's signal or on abort(); it reaches the provider
			// request and ends the read loop below at once.
			const signal = opts.signal
				? AbortSignal.any([opts.signal, controller.signal])
				: controller.signal;
			let accumulated = '';

			/** Cancel a pending read when the stream is aborted */
			function cancelOnAbort(reader: ReadableStreamDefaultReader<string>): () => void {
				const onAbort = () => {
					reader.cancel().catch(() => {});
				};
				// Aborted while the response was on its way: cancel right away
				if (signal.aborted) onAbort();
				else signal.addEventListener('abort', onAbort, { once: true });
				return () => signal.removeEventListener('abort', onAbort);
			}

			async function* generate(): AsyncGenerator<StreamChunk, void, unknown> {
				// Workers AI streaming
				if (isWorkersAiModel(opts.model)) {
					throwIfAborted(signal);

					const result = await ai
						.run(
							opts.model as Parameters<Ai['run']>[0],
							{ ...buildWorkersAiBody(opts), stream: true },
							{ ...(gateway ? { gateway: { id: gateway } } : {}), signal },
						)
						.catch((error: unknown) => {
							throw workersAiError(error, signal);
						});

					// Workers AI streaming returns a ReadableStream
					const stream = result as unknown as ReadableStream<Uint8Array>;
					const decoder = new TextDecoderStream();
					const pipePromise = stream.pipeTo(
						decoder.writable as WritableStream<Uint8Array>,
					);
					pipePromise.catch(() => {}); // Errors surface via reader
					const reader = decoder.readable.getReader();
					const stopCancelling = cancelOnAbort(reader);

					let buffer = '';
					let lastUsage: TokenUsage | undefined;
					try {
						while (true) {
							// Check abort between reads
							if (signal.aborted) break;

							const { done, value } = await reader.read();
							if (done || signal.aborted) break;

							buffer += value;
							const lines = buffer.split('\n');
							buffer = lines.pop() ?? '';

							for (const line of lines) {
								const data = parseSSELine(line.trim());
								if (!data || data === '[DONE]') continue;

								try {
									const parsed = JSON.parse(data) as Record<string, unknown>;
									if (parsed.usage) lastUsage = workersAiUsage(parsed.usage);
									const delta = (parsed.response as string) ?? '';
									const toolCalls = parsed.tool_calls as StreamChunk['tool_calls'];
									if (!delta && !toolCalls?.length) continue;

									accumulated += delta;
									yield {
										delta,
										accumulated,
										done: false,
										tool_calls: toolCalls,
									};
								} catch {
									// Skip malformed chunks
								}
							}
						}
					} finally {
						stopCancelling();
						reader.releaseLock();
					}

					// If aborted (cancelled), throw rather than yielding a normal completion
					if (signal.aborted) {
						throw createAiError('STREAM_INTERRUPTED', {
							message: 'Stream was cancelled',
						});
					}

					yield {
						delta: '',
						accumulated,
						done: true,
						usage: lastUsage,
						finish_reason: 'stop',
					};
					return;
				}

				// External models via gateway
				const response = await gatewayFetch({ ...opts, signal }, true);

				if (!response.ok) throw await providerError(response);

				const body = response.body;
				if (!body) {
					throw createAiError('PROVIDER_ERROR', { message: 'Empty response body' });
				}

				const bodyDecoder = new TextDecoderStream();
				const pipePromise = body.pipeTo(
					bodyDecoder.writable as WritableStream<Uint8Array>,
				);
				pipePromise.catch(() => {}); // Errors surface via reader
				const reader = bodyDecoder.readable.getReader();
				const stopCancelling = cancelOnAbort(reader);
				let buffer = '';
				let lastUsage: TokenUsage | undefined;
				let lastFinishReason: CompletionResult['finish_reason'] | undefined;

				try {
					while (true) {
						if (signal.aborted) break;
						const { done, value } = await reader.read();
						if (done || signal.aborted) break;

						buffer += value;
						const lines = buffer.split('\n');
						buffer = lines.pop() ?? '';

						for (const line of lines) {
							const data = parseSSELine(line.trim());
							if (!data) continue;
							if (data === '[DONE]') continue;

							try {
								const parsed = JSON.parse(data) as Record<string, unknown>;
								const choices = parsed.choices as Record<string, unknown>[] | undefined;
								const choice = choices?.[0];
								if (!choice) continue;

								const delta = choice.delta as Record<string, unknown> | undefined;
								const content = (delta?.content as string) ?? '';
								const finish = choice.finish_reason as
									| CompletionResult['finish_reason']
									| null;
								const toolCalls = delta?.tool_calls as StreamChunk['tool_calls'];

								if (parsed.usage) lastUsage = parsed.usage as TokenUsage;
								if (finish) lastFinishReason = finish;

								if (content || toolCalls?.length) {
									accumulated += content;
									yield {
										delta: content,
										accumulated,
										done: false,
										tool_calls: toolCalls,
									};
								}
							} catch {
								// Skip malformed chunks
							}
						}
					}
				} finally {
					stopCancelling();
					reader.releaseLock();
				}

				if (signal.aborted) {
					throw createAiError('STREAM_INTERRUPTED', { message: 'Stream was cancelled' });
				}

				yield {
					delta: '',
					accumulated,
					done: true,
					usage: lastUsage,
					finish_reason: lastFinishReason ?? 'stop',
				};
			}

			const gen = generate();
			return Object.assign(gen, {
				stream_id,
				abort: () => controller.abort(),
			});
		},

		async embed(opts: EmbeddingOptions): Promise<EmbeddingResult> {
			const model = opts.model ?? '@cf/baai/bge-base-en-v1.5';
			const inputs = Array.isArray(opts.input) ? opts.input : [opts.input];
			const gatewayOpts = gateway ? { gateway: { id: gateway } } : undefined;

			// Workers AI embedding models
			if (model.startsWith('@cf/')) {
				const result = (await ai
					.run(
						model as Parameters<Ai['run']>[0],
						{
							text: inputs,
						} as Record<string, unknown>,
						gatewayOpts,
					)
					.catch((error: unknown) => {
						throw workersAiError(error);
					})) as Record<string, unknown>;

				const data = result.data as number[][] | undefined;
				if (!data) {
					throw createAiError('EMBEDDING_FAILED', {
						message: 'No embedding data returned',
					});
				}

				return {
					vectors: data,
					model,
					usage: { prompt_tokens: 0, total_tokens: 0 },
				};
			}

			// External embedding models via gateway
			const gw = getGateway();
			if (!gw) {
				throw createAiError('GATEWAY_ERROR', {
					message: 'No gateway configured for external embedding model',
				});
			}

			// NOTE: `query` is the request body in CF's gateway binding (confusing naming by CF)
			const response = (await gw.run({
				provider: 'compat',
				endpoint: 'embeddings',
				headers: { 'Content-Type': 'application/json' },
				query: {
					model,
					input: inputs,
				} as unknown as Record<string, string>,
			})) as unknown as Response;

			if (!response.ok) throw await providerError(response);

			const json = (await response.json()) as Record<string, unknown>;
			const embeddings =
				(json.data as { embedding: number[] }[])?.map((d) => d.embedding) ?? [];
			const usage = json.usage as
				| { prompt_tokens: number; total_tokens: number }
				| undefined;

			return {
				vectors: embeddings,
				model,
				usage: usage ?? { prompt_tokens: 0, total_tokens: 0 },
			};
		},

		async getProviderUrl(provider: string): Promise<string> {
			const gw = getGateway();
			if (!gw) {
				throw createAiError('GATEWAY_ERROR', { message: 'No gateway configured' });
			}
			return gw.getUrl(provider);
		},
	};
}
