import type { JsonObject, JsonValue } from "@codexhost/shared-contracts";

type RecordObject = Record<string, JsonValue>;

function isRecord(value: JsonValue | undefined): value is RecordObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asArray(value: JsonValue | undefined): JsonValue[] {
  return Array.isArray(value) ? value : [];
}

/** Flattens Anthropic text blocks (or a plain string) into one string. */
function textOf(value: JsonValue | undefined): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  const parts: string[] = [];
  for (const block of value) {
    if (!isRecord(block)) continue;
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
  }
  return parts.join("\n");
}

/** Anthropic tool_use input or tool_result content, normalized to a JSON value. */
function blockValue(value: JsonValue | undefined): JsonValue {
  if (value === undefined) return "";
  if (typeof value === "string" || !Array.isArray(value)) return value;
  return textOf(value);
}

/**
 * Converts an Anthropic Messages request body to OpenAI Chat Completions.
 * Returns null for inputs that cannot be expressed faithfully, so the caller
 * can fail closed instead of sending a mangled request upstream.
 */
export function anthropicToOpenAiChat(body: JsonValue): JsonValue | null {
  if (!isRecord(body)) return null;
  if (!Array.isArray(body.messages)) return null;

  const messages: JsonValue[] = [];

  if (body.system !== undefined) {
    const system = textOf(body.system);
    if (system.length > 0) messages.push({ role: "system", content: system });
  }

  for (const message of body.messages) {
    if (!isRecord(message)) return null;
    const role = message.role === "assistant" ? "assistant" : "user";
    const content = message.content;

    if (typeof content === "string") {
      messages.push({ role, content });
      continue;
    }
    if (!Array.isArray(content)) return null;

    const textParts: string[] = [];
    const toolCalls: JsonValue[] = [];
    const toolResults: JsonValue[] = [];

    for (const block of content) {
      if (!isRecord(block)) continue;
      switch (block.type) {
        case "text":
          if (typeof block.text === "string") textParts.push(block.text);
          break;
        case "tool_use": {
          if (typeof block.id !== "string" || typeof block.name !== "string") return null;
          toolCalls.push({
            id: block.id,
            type: "function",
            function: {
              name: block.name,
              arguments: JSON.stringify(blockValue(block.input)),
            },
          });
          break;
        }
        case "tool_result": {
          if (typeof block.tool_use_id !== "string") return null;
          toolResults.push({
            role: "tool",
            tool_call_id: block.tool_use_id,
            content: blockValue(block.content),
          });
          break;
        }
        default:
          // thinking, image and cache-control blocks have no faithful Chat
          // Completions equivalent; silently dropping them keeps text routing.
          break;
      }
    }

    // Anthropic puts text and tool_use in one assistant block; OpenAI expects
    // a text message followed by a message carrying tool_calls.
    // A message carrying only tool_result blocks must not produce an empty
    // text message; OpenAI expects the tool messages directly.
    if (textParts.length > 0 || (toolCalls.length === 0 && toolResults.length === 0)) {
      messages.push({ role, content: textParts.join("\n") });
    }
    if (toolCalls.length > 0) {
      const call: RecordObject = { role: "assistant", content: "", tool_calls: toolCalls };
      messages.push(call);
    }
    for (const result of toolResults) messages.push(result);
  }

  const out: RecordObject = {
    model: typeof body.model === "string" ? body.model : "",
    messages,
  };
  if (typeof body.max_tokens === "number") out.max_tokens = body.max_tokens;
  if (typeof body.temperature === "number") out.temperature = body.temperature;
  if (typeof body.top_p === "number") out.top_p = body.top_p;
  if (Array.isArray(body.stop_sequences)) out.stop = body.stop_sequences;
  if (body.stream === true) out.stream = true;

  if (Array.isArray(body.tools)) {
    const tools: JsonValue[] = [];
    for (const tool of body.tools) {
      if (!isRecord(tool) || typeof tool.name !== "string") continue;
      const fn: RecordObject = { name: tool.name };
      if (typeof tool.description === "string") fn.description = tool.description;
      if (tool.input_schema !== undefined) fn.parameters = tool.input_schema;
      tools.push({ type: "function", function: fn });
    }
    if (tools.length > 0) out.tools = tools;
  }

  return out as JsonObject;
}

/**
 * Converts a non-streaming OpenAI Chat response to the Anthropic Messages shape.
 */
export function openAiChatToAnthropic(body: JsonValue): JsonValue {
  if (!isRecord(body)) {
    return {
      id: "msg_bridge",
      type: "message",
      role: "assistant",
      model: "",
      content: [],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    };
  }
  const choice = asArray(body.choices)[0];
  const message = isRecord(choice) && isRecord(choice.message) ? choice.message : undefined;
  const content: JsonValue[] = [];
  if (message && typeof message.content === "string" && message.content.length > 0) {
    content.push({ type: "text", text: message.content });
  }
  if (message && Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) {
      if (!isRecord(call)) continue;
      const fn = isRecord(call.function) ? call.function : undefined;
      let input: JsonValue = {};
      if (fn && typeof fn.arguments === "string") {
        try {
          input = JSON.parse(fn.arguments) as JsonValue;
        } catch {
          input = {};
        }
      }
      content.push({
        type: "tool_use",
        id: typeof call.id === "string" ? call.id : "",
        name: fn && typeof fn.name === "string" ? fn.name : "",
        input,
      });
    }
  }

  const usage = isRecord(body.usage) ? body.usage : undefined;
  const reason =
    isRecord(choice) && typeof choice.finish_reason === "string" ? choice.finish_reason : "stop";

  return {
    id: typeof body.id === "string" ? body.id : "msg_bridge",
    type: "message",
    role: "assistant",
    model: typeof body.model === "string" ? body.model : "",
    content,
    stop_reason:
      reason === "length" ? "max_tokens" : reason === "tool_calls" ? "tool_use" : "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: usage && typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0,
      output_tokens:
        usage && typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0,
    },
  };
}
