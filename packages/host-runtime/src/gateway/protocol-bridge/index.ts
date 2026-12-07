import type { JsonValue, ModelProviderWireFormat } from "@codexhost/shared-contracts";

import {
  anthropicToOpenAiChat,
  openAiChatToAnthropic,
} from "./anthropic-openai.js";
import { OpenAiToAnthropicStreamState } from "./stream-state.js";

/** Direction of a wire-format bridge. */
export interface WireBridge {
  readonly from: ModelProviderWireFormat;
  readonly to: ModelProviderWireFormat;
  /** Rewrites the request body. Null means the request cannot be bridged. */
  convertRequest(body: JsonValue): JsonValue | null;
  /** Rewrites a non-streaming response body. */
  convertResponse(body: JsonValue): JsonValue;
  /** Per-request SSE transformer for streaming responses. */
  createStreamTransformer(): {
    onChunk(chunk: JsonValue): string[];
    onEnd(): string[];
  };
}

const anthropicToChat: WireBridge = {
  from: "anthropic",
  to: "openai-chat",
  convertRequest: anthropicToOpenAiChat,
  // Request goes Anthropic→Chat, so the Chat response must come back to Anthropic.
  convertResponse: openAiChatToAnthropic,
  createStreamTransformer: () => new OpenAiToAnthropicStreamState(),
};

const chatToAnthropic: WireBridge = {
  from: "openai-chat",
  to: "anthropic",
  convertRequest: () => null,
  convertResponse: openAiChatToAnthropic,
  createStreamTransformer: () => ({ onChunk: () => [], onEnd: () => [] }),
};

/** Looks up a bridge for a request/upstream wire-format pair. */
export function wireBridge(
  from: ModelProviderWireFormat,
  to: ModelProviderWireFormat,
): WireBridge | null {
  if (from === to) return null;
  if (from === "anthropic" && to === "openai-chat") return anthropicToChat;
  if (from === "openai-chat" && to === "anthropic") return chatToAnthropic;
  return null;
}

/** True when the two wire formats can be bridged in either direction. */
export function canBridge(
  from: ModelProviderWireFormat,
  to: ModelProviderWireFormat,
): boolean {
  return wireBridge(from, to) !== null;
}
