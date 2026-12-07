import type { JsonValue } from "@codexhost/shared-contracts";

import { openAiStopReasonToAnthropic } from "./mappings.js";

type RecordObject = Record<string, JsonValue>;

function isRecord(value: JsonValue | undefined): value is RecordObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sse(event: string, data: RecordObject): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Per-request SSE transformer: OpenAI Chat chunks in, Anthropic Messages
 * events out. One instance must not be shared between requests.
 */
export class OpenAiToAnthropicStreamState {
  #started = false;
  #textBlockOpen = false;
  #tools = new Map<number, { block: number; name: string; id: string }>();
  #nextBlock = 1;
  #usage: RecordObject | null = null;

  onChunk(chunk: JsonValue): string[] {
    if (!isRecord(chunk)) return [];
    const out: string[] = [];
    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    const choice = choices.length > 0 && isRecord(choices[0]) ? choices[0] : undefined;
    const delta = choice && isRecord(choice.delta) ? choice.delta : undefined;

    if (isRecord(chunk.usage)) {
      this.#usage = {
        input_tokens:
          typeof chunk.usage.prompt_tokens === "number" ? chunk.usage.prompt_tokens : 0,
        output_tokens:
          typeof chunk.usage.completion_tokens === "number" ? chunk.usage.completion_tokens : 0,
      };
    }

    if (!this.#started) {
      this.#started = true;
      out.push(
        sse("message_start", {
          type: "message_start",
          message: {
            id: typeof chunk.id === "string" ? chunk.id : "msg_bridge",
            type: "message",
            role: "assistant",
            model: typeof chunk.model === "string" ? chunk.model : "",
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 },
          },
        }),
      );
      // Text block 0 is opened lazily, on the first text delta, so a pure
      // tool-call stream does not emit an empty text block.
    }

    const text = delta && typeof delta.content === "string" ? delta.content : "";
    if (text.length > 0) {
      if (!this.#textBlockOpen) {
        this.#textBlockOpen = true;
        out.push(
          sse("content_block_start", {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          }),
        );
      }
      out.push(
        sse("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text },
        }),
      );
    }

    if (delta && Array.isArray(delta.tool_calls)) {
      for (const call of delta.tool_calls) {
        if (!isRecord(call)) continue;
        const index = typeof call.index === "number" ? call.index : 0;
        let tracked = this.#tools.get(index);
        if (!tracked) {
          const fn = isRecord(call.function) ? call.function : undefined;
          tracked = {
            block: this.#nextBlock++,
            name: fn && typeof fn.name === "string" ? fn.name : "",
            id: typeof call.id === "string" ? call.id : "",
          };
          this.#tools.set(index, tracked);
          out.push(
            sse("content_block_start", {
              type: "content_block_start",
              index: tracked.block,
              content_block: {
                type: "tool_use",
                id: tracked.id,
                name: tracked.name,
                input: {},
              },
            }),
          );
        }
        const fn = isRecord(call.function) ? call.function : undefined;
        const args = fn && typeof fn.arguments === "string" ? fn.arguments : "";
        if (args.length > 0) {
          out.push(
            sse("content_block_delta", {
              type: "content_block_delta",
              index: tracked.block,
              delta: { type: "input_json_delta", partial_json: args },
            }),
          );
        }
      }
    }

    if (choice && typeof choice.finish_reason === "string") {
      out.push(...this.#finish(choice.finish_reason));
    }
    return out;
  }

  /** Emits terminal events when the upstream stream ends without a finish reason. */
  onEnd(): string[] {
    if (!this.#started) return [];
    return this.#finish("stop");
  }

  #finish(reason: string): string[] {
    const out: string[] = [];
    if (this.#textBlockOpen) {
      out.push(sse("content_block_stop", { type: "content_block_stop", index: 0 }));
      this.#textBlockOpen = false;
    }
    for (const tracked of this.#tools.values()) {
      out.push(
        sse("content_block_stop", {
          type: "content_block_stop",
          index: tracked.block,
        }),
      );
    }
    out.push(
      sse("message_delta", {
        type: "message_delta",
        delta: { stop_reason: openAiStopReasonToAnthropic(reason) },
        usage: this.#usage ?? { input_tokens: 0, output_tokens: 0 },
      }),
    );
    out.push(sse("message_stop", { type: "message_stop" }));
    this.#tools.clear();
    return out;
  }
}
