import type { TokenUsage, AiErrorCode, ToolCall } from './ai.type.js';

// ── WebSocket message types for AI streaming ────────────────────────────────

/** Server streams a chunk of AI-generated text to the client */
export interface AiStreamChunkMessage {
	event: 'ai:stream:chunk';
	stream_id: string;
	delta: string;
	/**
	 * Where `delta` starts in the stream's text. The client places each chunk
	 * by it, so a resume reply and live chunks that overlap or arrive out of
	 * order still add up to the text exactly once.
	 */
	offset: number;
	done: boolean;
	usage?: TokenUsage;
	finish_reason?: string;
	tool_calls?: ToolCall[];
}

/** Server signals a stream error */
export interface AiStreamErrorMessage {
	event: 'ai:stream:error';
	stream_id: string;
	message: string;
	code: AiErrorCode;
}

/** Embedding status changed (broadcast after alarm processing) */
export interface AiEmbeddingUpdatedMessage {
	event: 'ai:embedding:updated';
	entity_type: string;
	id: string | number;
	embedding_status: string;
}

/** Union of all AI-specific WebSocket messages */
export type AiWebsocketMessage =
	| AiStreamChunkMessage
	| AiStreamErrorMessage
	| AiEmbeddingUpdatedMessage;
