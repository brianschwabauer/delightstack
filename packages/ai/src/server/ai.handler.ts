import { DelightError } from '@delightstack/utilities';
import type {
	RequestEventLike,
	CompletionOptions,
	ConversationMessage,
	EmbeddingOptions,
	ToolCall,
	ToolDefinition,
} from '../types/index.js';
import type { AiServer } from './ai.server.js';
import { createAiError } from './ai.errors.js';

// ── Types ───────────────────────────────────────────────────────────────────

/**
 * Minimal SvelteKit Handle type (avoids hard dependency on @sveltejs/kit).
 * Generic over the event so SvelteKit's `Handle`/`resolve` stay assignable
 * under contravariance.
 */
type Handle = <Event extends RequestEventLike>(input: {
	event: Event;
	resolve: (event: Event) => Promise<Response> | Response;
}) => Promise<Response> | Response;

/** Options for createAiHandle() */
export interface AiHandleOptions {
	/** Path prefix for AI API routes. Default: '/api/ai' */
	path?: string;

	/**
	 * Returns the AI server instance for the current request.
	 * Return undefined if AI is not available (e.g. no auth).
	 */
	getAi: (event: RequestEventLike) => AiServer | undefined;

	/**
	 * Authorization hook. Return true to allow, false to reject with 401.
	 * Default: checks event.locals.session is truthy.
	 */
	authorize?: (event: RequestEventLike) => boolean | Promise<boolean>;

	/**
	 * The chat models a client may request for completions and streams. Any
	 * other model answers 400. Required and non-empty: without it any signed-in
	 * user could spend your provider budget on any model the gateway routes.
	 */
	models: string[];

	/**
	 * The embedding models a client may request. Any other model answers 400.
	 * Default: `['@cf/baai/bge-base-en-v1.5']`, the model used when an embed
	 * request names none.
	 */
	embedding_models?: string[];

	/**
	 * Extra model check, run after the `models` list for completions and
	 * streams, and after the `embedding_models` list for embed requests. Throw
	 * or return false to reject the model (403).
	 */
	validateModel?: (model: string, event: RequestEventLike) => boolean | Promise<boolean>;

	/**
	 * Called before every provider call (complete, stream, embed). Throw a
	 * `DelightError` with status 429 to refuse; it becomes the response.
	 * Injected rather than built in: the only correct counter on Workers lives
	 * in a Durable Object the application owns. `user_id` is null for an
	 * anonymous caller.
	 */
	rateLimit?: (ctx: {
		event: RequestEventLike;
		user_id: string | null;
		model: string;
	}) => void | Promise<void>;

	/**
	 * The authenticated user's ID, sent to AI Gateway as `user_id` and recorded
	 * as the owner of each stream (only the owner may resume or cancel it).
	 * Never read from the request body.
	 * Default: `locals.session.uid`, then `locals.session.user_id`.
	 */
	getUserId?: (event: RequestEventLike) => string | null | undefined;

	/**
	 * Accept `tools` and `metadata` from the client. Off by default: tool
	 * definitions steer what the model may ask your app to run, and metadata
	 * feeds AI Gateway logging and routing. Default: false
	 */
	allow_client_tools?: boolean;

	/**
	 * Accept a `system` string and `role: 'system'` messages from the client.
	 * When off, a client-sent `system` is ignored and a system message answers
	 * 400. When on, they count toward `max_message_chars` like other message
	 * content. Default: false
	 */
	allow_client_system?: boolean;

	/** Most messages accepted in one completion request (400 beyond). Default: 200 */
	max_messages?: number;

	/** Most characters of message content in one completion request (400 beyond). Default: 200,000 */
	max_message_chars?: number;

	/** Most inputs in one embed request (400 beyond). Default: 100 */
	max_embed_inputs?: number;

	/** Most characters across all inputs of one embed request (400 beyond). Default: 200,000 */
	max_embed_chars?: number;
}

// ── Validation helpers ──────────────────────────────────────────────────────

/** Maximum allowed max_tokens to prevent accidental budget burns */
const MAX_TOKENS_LIMIT = 128_000;

const DEFAULT_MAX_MESSAGES = 200;
const DEFAULT_MAX_MESSAGE_CHARS = 200_000;
const DEFAULT_MAX_EMBED_INPUTS = 100;
const DEFAULT_MAX_EMBED_CHARS = 200_000;

/** The gateway's embedding model when the request names none (see ai.gateway.ts) */
const DEFAULT_EMBEDDING_MODEL = '@cf/baai/bge-base-en-v1.5';

/** Default user ID lookup: `@delightstack/auth` sessions carry it as `uid` */
function sessionUserId(event: RequestEventLike): string | null {
	const session = event.locals.session as
		| { uid?: unknown; user_id?: unknown }
		| undefined;
	if (typeof session?.uid === 'string' && session.uid) return session.uid;
	if (typeof session?.user_id === 'string' && session.user_id) return session.user_id;
	return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validateToolCalls(value: unknown): ToolCall[] {
	if (!Array.isArray(value)) {
		throw DelightError.badRequest('tool_calls must be an array');
	}
	return value.map((call) => {
		const fn = isRecord(call) ? call.function : undefined;
		if (
			!isRecord(call) ||
			typeof call.id !== 'string' ||
			!isRecord(fn) ||
			typeof fn.name !== 'string' ||
			typeof fn.arguments !== 'string'
		) {
			throw DelightError.badRequest(
				'Each tool call must have an id and a function with a name and string arguments',
			);
		}
		return {
			id: call.id,
			type: 'function',
			function: { name: fn.name, arguments: fn.arguments },
		};
	});
}

function validateTools(value: unknown): ToolDefinition[] {
	if (!Array.isArray(value)) {
		throw DelightError.badRequest('tools must be an array');
	}
	return value.map((tool) => {
		const fn = isRecord(tool) ? tool.function : undefined;
		if (
			!isRecord(tool) ||
			tool.type !== 'function' ||
			!isRecord(fn) ||
			typeof fn.name !== 'string' ||
			(fn.description != null && typeof fn.description !== 'string') ||
			(fn.parameters != null && !isRecord(fn.parameters))
		) {
			throw DelightError.badRequest(
				"Each tool must be { type: 'function', function: { name, description?, parameters? } }",
			);
		}
		return {
			type: 'function',
			function: {
				name: fn.name,
				description: (fn.description as string | undefined) ?? '',
				parameters: (fn.parameters as Record<string, unknown> | undefined) ?? {},
			},
		};
	});
}

function validateMetadata(value: unknown): Record<string, string> {
	if (!isRecord(value) || Object.values(value).some((v) => typeof v !== 'string')) {
		throw DelightError.badRequest('metadata must be an object of string values');
	}
	return { ...(value as Record<string, string>) };
}

/** Safely parse JSON from a request, returning a clean error on invalid JSON */
async function parseJsonBody(request: Request): Promise<unknown> {
	try {
		return await request.json();
	} catch {
		throw DelightError.badRequest('Invalid JSON in request body');
	}
}

/**
 * Build completion options from the client-settable fields only. Anything
 * else in the body (`user_id`, `signal`, `system` unless `allow_client_system`
 * is on, and `tools`/`metadata` unless `allow_client_tools` is on) is dropped,
 * never forwarded.
 */
function validateCompletionOptions(
	body: unknown,
	handleOpts: AiHandleOptions,
): CompletionOptions {
	if (!body || typeof body !== 'object') {
		throw DelightError.badRequest('Request body must be a JSON object');
	}

	const obj = body as Record<string, unknown>;

	if (!Array.isArray(obj.messages) || obj.messages.length === 0) {
		throw DelightError.badRequest('messages must be a non-empty array');
	}

	const max_messages = handleOpts.max_messages ?? DEFAULT_MAX_MESSAGES;
	if (obj.messages.length > max_messages) {
		throw DelightError.badRequest(`messages must have at most ${max_messages} entries`);
	}

	if (typeof obj.model !== 'string' || !obj.model.trim()) {
		throw DelightError.badRequest('model must be a non-empty string');
	}

	if (obj.max_tokens != null) {
		if (
			typeof obj.max_tokens !== 'number' ||
			obj.max_tokens < 1 ||
			obj.max_tokens > MAX_TOKENS_LIMIT
		) {
			throw DelightError.badRequest(
				`max_tokens must be between 1 and ${MAX_TOKENS_LIMIT}`,
			);
		}
	}

	if (obj.temperature != null) {
		if (
			typeof obj.temperature !== 'number' ||
			obj.temperature < 0 ||
			obj.temperature > 2
		) {
			throw DelightError.badRequest('temperature must be between 0 and 2');
		}
	}

	if (obj.top_p != null) {
		if (typeof obj.top_p !== 'number' || obj.top_p < 0 || obj.top_p > 1) {
			throw DelightError.badRequest('top_p must be between 0 and 1');
		}
	}

	if (
		obj.response_format != null &&
		!(
			isRecord(obj.response_format) &&
			(obj.response_format.type === 'text' || obj.response_format.type === 'json_object')
		)
	) {
		throw DelightError.badRequest("response_format.type must be 'text' or 'json_object'");
	}

	// Validate each message has role + content, copying only known fields
	const max_chars = handleOpts.max_message_chars ?? DEFAULT_MAX_MESSAGE_CHARS;
	let total_chars = 0;
	let system: string | undefined;
	if (handleOpts.allow_client_system && obj.system != null) {
		if (typeof obj.system !== 'string') {
			throw DelightError.badRequest('system must be a string');
		}
		system = obj.system;
		total_chars += system.length;
		if (total_chars > max_chars) {
			throw DelightError.badRequest(
				`messages must have at most ${max_chars} characters of content in total`,
			);
		}
	}
	const messages: ConversationMessage[] = [];
	for (const msg of obj.messages) {
		if (!msg || typeof msg !== 'object') {
			throw DelightError.badRequest('Each message must be an object');
		}
		const m = msg as Record<string, unknown>;
		if (
			typeof m.role !== 'string' ||
			!['system', 'user', 'assistant', 'tool'].includes(m.role)
		) {
			throw DelightError.badRequest('Each message must have a valid role');
		}
		if (m.role === 'system' && !handleOpts.allow_client_system) {
			throw DelightError.badRequest('System messages are not accepted from the client');
		}
		// Assistant messages may have null content (e.g. tool-call-only messages)
		if (m.role === 'assistant') {
			if (m.content != null && typeof m.content !== 'string') {
				throw DelightError.badRequest(
					'Assistant message content must be a string or null',
				);
			}
		} else if (typeof m.content !== 'string') {
			throw DelightError.badRequest('Each message must have string content');
		}

		const message: ConversationMessage = {
			role: m.role as ConversationMessage['role'],
			content: (m.content as string | null | undefined) ?? null,
		};
		total_chars += message.content?.length ?? 0;
		if (m.tool_call_id != null) {
			if (typeof m.tool_call_id !== 'string') {
				throw DelightError.badRequest('tool_call_id must be a string');
			}
			message.tool_call_id = m.tool_call_id;
		}
		if (m.tool_calls != null) {
			message.tool_calls = validateToolCalls(m.tool_calls);
			for (const call of message.tool_calls) {
				total_chars += call.function.name.length + call.function.arguments.length;
			}
		}
		if (total_chars > max_chars) {
			throw DelightError.badRequest(
				`messages must have at most ${max_chars} characters of content in total`,
			);
		}
		messages.push(message);
	}

	const options: CompletionOptions = { messages, model: obj.model as string };
	if (obj.max_tokens != null) options.max_tokens = obj.max_tokens as number;
	if (obj.temperature != null) options.temperature = obj.temperature as number;
	if (obj.top_p != null) options.top_p = obj.top_p as number;
	if (obj.response_format != null) {
		options.response_format = obj.response_format as CompletionOptions['response_format'];
	}
	if (system !== undefined) options.system = system;
	if (handleOpts.allow_client_tools) {
		if (obj.tools != null) options.tools = validateTools(obj.tools);
		if (obj.metadata != null) options.metadata = validateMetadata(obj.metadata);
	}
	return options;
}

function validateEmbeddingOptions(
	body: unknown,
	handleOpts: AiHandleOptions,
): EmbeddingOptions {
	if (!body || typeof body !== 'object') {
		throw DelightError.badRequest('Request body must be a JSON object');
	}

	const obj = body as Record<string, unknown>;

	if (typeof obj.input !== 'string' && !Array.isArray(obj.input)) {
		throw DelightError.badRequest('input must be a string or array of strings');
	}

	if (typeof obj.input === 'string') {
		if (!obj.input.trim()) {
			throw DelightError.badRequest('input must be a non-empty string');
		}
	}

	if (Array.isArray(obj.input)) {
		if (obj.input.length === 0) {
			throw DelightError.badRequest('input array must not be empty');
		}
		for (const item of obj.input) {
			if (typeof item !== 'string') {
				throw DelightError.badRequest('Each input must be a string');
			}
			if (!item.trim()) {
				throw DelightError.badRequest('Each input must be a non-empty string');
			}
		}
	}

	if (obj.model != null && (typeof obj.model !== 'string' || !obj.model.trim())) {
		throw DelightError.badRequest('model must be a non-empty string');
	}

	const input = obj.input as string | string[];
	const inputs = Array.isArray(input) ? input : [input];
	const max_inputs = handleOpts.max_embed_inputs ?? DEFAULT_MAX_EMBED_INPUTS;
	if (inputs.length > max_inputs) {
		throw DelightError.badRequest(`input must have at most ${max_inputs} entries`);
	}
	const max_chars = handleOpts.max_embed_chars ?? DEFAULT_MAX_EMBED_CHARS;
	if (inputs.reduce((sum, item) => sum + item.length, 0) > max_chars) {
		throw DelightError.badRequest(
			`input must have at most ${max_chars} characters in total`,
		);
	}

	const options: EmbeddingOptions = { input };
	if (typeof obj.model === 'string') options.model = obj.model;
	return options;
}

async function checkModel(
	model: string,
	event: RequestEventLike,
	handleOpts: AiHandleOptions,
): Promise<void> {
	if (!handleOpts.validateModel) return;
	const allowed = await handleOpts.validateModel(model, event);
	if (!allowed) {
		throw DelightError.forbidden(`Model '${model}' is not allowed`);
	}
}

async function checkChatModel(
	model: string,
	event: RequestEventLike,
	handleOpts: AiHandleOptions,
): Promise<void> {
	if (!handleOpts.models.includes(model)) {
		throw DelightError.badRequest(`Model '${model}' is not available`);
	}
	await checkModel(model, event, handleOpts);
}

/** A DelightError thrown in a Durable Object arrives as a plain Error with its own `status` */
function isCrossedDelightError(error: unknown): boolean {
	return (
		error instanceof Error && typeof (error as { status?: unknown }).status === 'number'
	);
}

function userIdFor(event: RequestEventLike, handleOpts: AiHandleOptions): string | null {
	return (
		(handleOpts.getUserId ? handleOpts.getUserId(event) : sessionUserId(event)) ?? null
	);
}

function validateStreamId(body: unknown): { stream_id: string } {
	if (!body || typeof body !== 'object') {
		throw DelightError.badRequest('Request body must be a JSON object');
	}

	const obj = body as Record<string, unknown>;

	if (typeof obj.stream_id !== 'string' || !obj.stream_id.trim()) {
		throw DelightError.badRequest('stream_id must be a non-empty string');
	}

	return { stream_id: obj.stream_id };
}

function validateResume(body: unknown): { stream_id: string; last_offset: number } {
	const { stream_id } = validateStreamId(body);
	const { last_offset } = body as Record<string, unknown>;
	if (
		typeof last_offset !== 'number' ||
		!Number.isInteger(last_offset) ||
		last_offset < 0
	) {
		throw DelightError.badRequest('last_offset must be a non-negative integer');
	}
	return { stream_id, last_offset };
}

// ── Handle ──────────────────────────────────────────────────────────────────

/**
 * Creates a SvelteKit Handle that exposes AI endpoints:
 *
 * - POST /api/ai/complete   — Non-streaming chat completion
 * - POST /api/ai/embed      — Generate embeddings
 * - POST /api/ai/stream     — Start a streaming completion (returns stream_id, streams via WebSocket)
 * - POST /api/ai/cancel     — Cancel an active stream
 * - POST /api/ai/resume     — Replay what a reconnecting client missed of a stream
 *
 * Resume and cancel go over HTTP because the stream buffers live in the
 * `AiServer` that `getAi` returns, not in the WebSocket server.
 *
 * Usage:
 *   const aiHandle = createAiHandle({
 *     getAi: (event) => event.locals.ai,
 *     models: ['@cf/meta/llama-3.1-8b-instruct', 'openai/gpt-4o-mini'],
 *   });
 *   export const handle = sequence(authHandle, aiHandle, databaseHandle);
 */
export function createAiHandle(options: AiHandleOptions): Handle {
	const prefix = options.path ?? '/api/ai';
	if (!Array.isArray(options.models) || options.models.length === 0) {
		throw new DelightError(
			'createAiHandle needs a non-empty `models` list of the chat models clients may request',
		);
	}

	return async ({ event, resolve }) => {
		const { pathname } = event.url;

		// Only intercept routes under the AI prefix
		if (!pathname.startsWith(prefix + '/') && pathname !== prefix) {
			return resolve(event);
		}

		// Only accept POST
		if (event.request.method !== 'POST') {
			return new Response(
				JSON.stringify({ status: 405, message: 'Method not allowed' }),
				{ status: 405, headers: { 'Content-Type': 'application/json' } },
			);
		}

		// Authorize
		const authorized = options.authorize
			? await options.authorize(event)
			: !!event.locals.session;

		if (!authorized) {
			return DelightError.unauthorized('Unauthorized').toResponse();
		}

		// Get AI instance
		const ai = options.getAi(event);
		if (!ai) {
			return DelightError.badRequest('AI not available').toResponse();
		}

		// Route to handler
		const route = pathname.slice(prefix.length);

		try {
			switch (route) {
				case '/complete':
					return await handleComplete(event, ai, options);
				case '/embed':
					return await handleEmbed(event, ai, options);
				case '/stream':
					return await handleStream(event, ai, options);
				case '/cancel':
					return await handleCancel(event, ai, options);
				case '/resume':
					return await handleResume(event, ai, options);
				default:
					return new Response(JSON.stringify({ status: 404, message: 'Not found' }), {
						status: 404,
						headers: { 'Content-Type': 'application/json' },
					});
			}
		} catch (error: unknown) {
			const err = DelightError.from(error);
			return err.toResponse();
		}
	};
}

// ── Route handlers ──────────────────────────────────────────────────────────

async function handleComplete(
	event: RequestEventLike,
	ai: AiServer,
	handleOpts: AiHandleOptions,
): Promise<Response> {
	const body = await parseJsonBody(event.request);
	const options = validateCompletionOptions(body, handleOpts);
	await checkChatModel(options.model, event, handleOpts);

	const user_id = userIdFor(event, handleOpts);
	if (user_id) options.user_id = user_id;
	await handleOpts.rateLimit?.({ event, user_id, model: options.model });

	let result;
	try {
		result = await ai.complete(options);
	} catch (error: unknown) {
		// A DelightError's message is meant for the browser; anything else (a
		// Workers AI model throwing, say) can hold account details. One that
		// crossed a Durable Object RPC boundary keeps its `status` but not its
		// class, so that counts as a DelightError too.
		if (DelightError.is(error) || isCrossedDelightError(error)) throw error;
		console.error('[@delightstack/ai] Completion failed:', error);
		throw createAiError('PROVIDER_ERROR');
	}
	return Response.json(result);
}

async function handleEmbed(
	event: RequestEventLike,
	ai: AiServer,
	handleOpts: AiHandleOptions,
): Promise<Response> {
	const body = await parseJsonBody(event.request);
	const options = validateEmbeddingOptions(body, handleOpts);
	const model = options.model ?? DEFAULT_EMBEDDING_MODEL;
	const embedding_models = handleOpts.embedding_models ?? [DEFAULT_EMBEDDING_MODEL];
	if (!embedding_models.includes(model)) {
		throw DelightError.badRequest(`Model '${model}' is not available`);
	}
	await checkModel(model, event, handleOpts);
	await handleOpts.rateLimit?.({ event, user_id: userIdFor(event, handleOpts), model });
	const result = await ai.embed(options);
	return Response.json(result);
}

async function handleStream(
	event: RequestEventLike,
	ai: AiServer,
	handleOpts: AiHandleOptions,
): Promise<Response> {
	const body = await parseJsonBody(event.request);
	const options = validateCompletionOptions(body, handleOpts);
	await checkChatModel(options.model, event, handleOpts);

	const user_id = userIdFor(event, handleOpts);
	if (user_id) options.user_id = user_id;
	await handleOpts.rateLimit?.({ event, user_id, model: options.model });

	const result = await ai.streamToClient(options);
	return Response.json(result);
}

async function handleCancel(
	event: RequestEventLike,
	ai: AiServer,
	handleOpts: AiHandleOptions,
): Promise<Response> {
	const body = await parseJsonBody(event.request);
	const { stream_id } = validateStreamId(body);
	// null (not undefined) so an anonymous caller is checked, not trusted
	ai.cancelStream(stream_id, userIdFor(event, handleOpts));
	return Response.json({ ok: true });
}

async function handleResume(
	event: RequestEventLike,
	ai: AiServer,
	handleOpts: AiHandleOptions,
): Promise<Response> {
	const body = await parseJsonBody(event.request);
	const { stream_id, last_offset } = validateResume(body);
	// Awaited because `getAi` may hand back a Durable Object stub, whose
	// methods answer with promises. null (not undefined) as for cancel.
	const replay = await ai.resumeStream(
		stream_id,
		last_offset,
		userIdFor(event, handleOpts),
	);
	return Response.json(replay);
}
