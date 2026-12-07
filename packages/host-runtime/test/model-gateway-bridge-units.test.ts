import { describe, expect, it } from "vitest";

import type { JsonValue } from "@codexhost/shared-contracts";

import {
  anthropicToOpenAiChat,
  openAiChatToAnthropic,
} from "../src/gateway/protocol-bridge/anthropic-openai.js";
import { OpenAiToAnthropicStreamState } from "../src/gateway/protocol-bridge/stream-state.js";
import { canBridge, wireBridge } from "../src/gateway/protocol-bridge/index.js";

describe("Anthropic ⇄ OpenAI request conversion", () => {
  it("lifts system text and flattens content blocks", () => {
    const converted = anthropicToOpenAiChat({
      model: "m",
      max_tokens: 32,
      system: [{ type: "text", text: "be brief" }],
      messages: [
        { role: "user", content: [{ type: "text", text: "hello" }] },
      ],
    });
    expect(converted).toEqual({
      model: "m",
      messages: [
        { role: "system", content: "be brief" },
        { role: "user", content: "hello" },
      ],
      max_tokens: 32,
    });
  });

  it("splits tool_use and tool_result into Chat Completions messages", () => {
    const converted = anthropicToOpenAiChat({
      model: "m",
      messages: [
        {
          role: "assistant",
          content: [
            { type: "text", text: "one moment" },
            { type: "tool_use", id: "call_1", name: "lookup", input: { q: "x" } },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "call_1", content: "found" },
          ],
        },
      ],
    });
    const messages = (converted as { messages: JsonValue[] }).messages;
    expect(messages).toEqual([
      { role: "assistant", content: "one moment" },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "lookup", arguments: JSON.stringify({ q: "x" }) },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: "found" },
    ]);
  });

  it("maps tools and stop sequences", () => {
    const converted = anthropicToOpenAiChat({
      model: "m",
      messages: [],
      tools: [{ name: "t", description: "d", input_schema: { type: "object" } }],
      stop_sequences: ["END"],
      stream: true,
    }) as Record<string, JsonValue>;
    expect(converted.tools).toEqual([
      { type: "function", function: { name: "t", description: "d", parameters: { type: "object" } } },
    ]);
    expect(converted.stop).toEqual(["END"]);
    expect(converted.stream).toBe(true);
  });

  it("rejects a request with no messages", () => {
    expect(anthropicToOpenAiChat({ model: "m" })).toBeNull();
  });

  it("converts a Chat response into an Anthropic message with tool_use", () => {
    const converted = openAiChatToAnthropic({
      id: "chatcmpl-1",
      model: "m",
      choices: [
        {
          index: 0,
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "lookup", arguments: '{"q":"x"}' },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 4 },
    }) as Record<string, JsonValue>;
    expect(converted.stop_reason).toBe("tool_use");
    expect(converted.content).toEqual([
      { type: "tool_use", id: "call_1", name: "lookup", input: { q: "x" } },
    ]);
    expect(converted.usage).toEqual({ input_tokens: 3, output_tokens: 4 });
  });

  it("tolerates malformed tool arguments", () => {
    const converted = openAiChatToAnthropic({
      choices: [
        {
          message: {
            content: "",
            tool_calls: [
              { id: "x", function: { name: "f", arguments: "not-json" } },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    }) as Record<string, JsonValue>;
    const content = converted.content as Record<string, JsonValue>[];
    expect(content[0].input).toEqual({});
  });
});

describe("Bridge registry", () => {
  it("bridges Anthropic requests over an OpenAI Chat source only", () => {
    expect(canBridge("anthropic", "openai-chat")).toBe(true);
    expect(canBridge("anthropic", "anthropic")).toBe(false);
    expect(canBridge("openai-chat", "anthropic")).toBe(true);
    expect(wireBridge("anthropic", "openai-responses")).toBeNull();
  });
});

describe("OpenAI → Anthropic stream transform", () => {
  it("emits message_start, text deltas, and terminal events", () => {
    const state = new OpenAiToAnthropicStreamState();
    const first = state.onChunk({ id: "c1", model: "m", choices: [{ delta: { role: "assistant" }, index: 0 }] });
    expect(first.map((event) => event.split("\n")[0])).toEqual(["event: message_start"]);

    const text = state.onChunk({
      choices: [{ delta: { content: "hel" }, index: 0 }],
    });
    expect(text[0]).toContain("content_block_start");
    expect(text[1]).toContain("text_delta");

    const more = state.onChunk({ choices: [{ delta: { content: "lo" }, index: 0 }] });
    expect(more).toHaveLength(1);
    expect(more[0]).toContain("lo");

    const finished = state.onChunk({
      choices: [{ delta: {}, index: 0, finish_reason: "stop" }],
      usage: { prompt_tokens: 2, completion_tokens: 1 },
    });
    const kinds = finished.map((event) => event.split("\n")[0]);
    expect(kinds).toEqual([
      "event: content_block_stop",
      "event: message_delta",
      "event: message_stop",
    ]);
    expect(finished.some((event) => event.includes('"stop_reason":"end_turn"'))).toBe(true);
  });

  it("maps tool_calls to tool_use blocks with input_json_delta", () => {
    const state = new OpenAiToAnthropicStreamState();
    state.onChunk({ id: "c", model: "m", choices: [{ delta: { role: "assistant" }, index: 0 }] });
    const start = state.onChunk({
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: "call_1", function: { name: "lookup", arguments: "" } },
            ],
          },
          index: 0,
        },
      ],
    });
    expect(start.some((event) => event.includes("event: content_block_start"))).toBe(true);
    expect(start.some((event) => event.includes('"type":"tool_use"'))).toBe(true);

    const args = state.onChunk({
      choices: [
        {
          delta: { tool_calls: [{ index: 0, function: { arguments: '{"q":' } }] },
          index: 0,
        },
      ],
    });
    expect(args[0]).toContain("input_json_delta");

    const end = state.onChunk({
      choices: [
        {
          delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] },
          index: 0,
          finish_reason: "tool_calls",
        },
      ],
    });
    expect(end.some((event) => event.includes('"stop_reason":"tool_use"'))).toBe(true);
  });

  it("closes an unfinished stream with end_turn", () => {
    const state = new OpenAiToAnthropicStreamState();
    state.onChunk({ id: "c", model: "m", choices: [{ delta: { content: "partial" }, index: 0 }] });
    const end = state.onEnd();
    expect(end.some((event) => event.includes("message_stop"))).toBe(true);
    expect(end.some((event) => event.includes('"stop_reason":"end_turn"'))).toBe(true);
  });
});
