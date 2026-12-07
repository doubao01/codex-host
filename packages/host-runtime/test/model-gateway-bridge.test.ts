import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { modelProviderIdSchema } from "@codexhost/shared-contracts";
import { describe, expect, it } from "vitest";

import { startModelGateway } from "../src/model-gateway-server.js";

const openaiId = modelProviderIdSchema.parse("bridge-openai");

type Captured = {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
};

async function openAiUpstream(handler: (body: unknown) => unknown): Promise<{
  endpoint: string;
  captured: Captured[];
  close: () => Promise<void>;
}> {
  const captured: Captured[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.once("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: unknown = null;
      try {
        body = JSON.parse(raw);
      } catch {
        /* keep raw */
      }
      captured.push({ path: request.url ?? "", headers: request.headers, body });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(handler(body)));
    });
  });
  await new Promise<void>((resolve) => server.listen({ host: "127.0.0.1", port: 0 }, resolve));
  const address = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${address.port}`,
    captured,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("Model Gateway protocol bridge", () => {
  it("bridges an Anthropic request to an OpenAI provider and converts the response", async () => {
    const upstream = await openAiUpstream(() => ({
      id: "chatcmpl-1",
      model: "bridge-model",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "hello from bridge" },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 12, completion_tokens: 5 },
    }));
    try {
      const gateway = await startModelGateway({
        providers: {
          getProvider: (id) =>
            id === openaiId
              ? {
                  id: openaiId,
                  name: "Bridge source",
                  wireFormat: "openai-chat",
                  baseUrl: upstream.endpoint,
                }
              : null,
          listPool: () => [],
          defaultProviderForWireFormat: (format) =>
            format === "openai-chat"
              ? {
                  id: openaiId,
                  name: "Bridge source",
                  wireFormat: "openai-chat",
                  baseUrl: upstream.endpoint,
                }
              : null,
        },
      });
      try {
        const response = await fetch(`${gateway.endpoint}/v1/messages`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${gateway.token}`,
          },
          body: JSON.stringify({
            model: "bridge-model",
            max_tokens: 64,
            system: "You are helpful.",
            messages: [{ role: "user", content: "hi" }],
          }),
        });
        expect(response.status).toBe(200);
        const result = (await response.json()) as Record<string, unknown>;
        expect(result.stop_reason).toBe("end_turn");
        expect(result.content).toEqual([{ type: "text", text: "hello from bridge" }]);
        expect(result.usage).toEqual({ input_tokens: 12, output_tokens: 5 });

        expect(upstream.captured).toHaveLength(1);
        expect(upstream.captured[0].path).toBe("/v1/chat/completions");
        const forwarded = upstream.captured[0].body as Record<string, unknown>;
        expect(forwarded.messages).toEqual([
          { role: "system", content: "You are helpful." },
          { role: "user", content: "hi" },
        ]);
      } finally {
        await gateway.close();
      }
    } finally {
      await upstream.close();
    }
  });

  it("keeps same-format traffic untouched", async () => {
    const upstream = await openAiUpstream(() => ({
      id: "chatcmpl-direct",
      model: "direct",
      choices: [
        { index: 0, message: { role: "assistant", content: "direct" }, finish_reason: "stop" },
      ],
      usage: {},
    }));
    try {
      const gateway = await startModelGateway({
        providers: {
          getProvider: (id) =>
            id === openaiId
              ? {
                  id: openaiId,
                  name: "Direct source",
                  wireFormat: "openai-chat",
                  baseUrl: upstream.endpoint,
                }
              : null,
          listPool: () => [],
          defaultProviderForWireFormat: (format) =>
            format === "openai-chat"
              ? {
                  id: openaiId,
                  name: "Direct source",
                  wireFormat: "openai-chat",
                  baseUrl: upstream.endpoint,
                }
              : null,
        },
      });
      try {
        const response = await fetch(`${gateway.endpoint}/v1/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${gateway.token}`,
          },
          body: JSON.stringify({ model: "direct", messages: [{ role: "user", content: "hi" }] }),
        });
        expect(response.status).toBe(200);
        const result = (await response.json()) as Record<string, unknown>;
        // A直通 response keeps OpenAI shape (no Anthropic stop_reason field).
        expect(result.stop_reason).toBeUndefined();
        expect(upstream.captured[0].body).toEqual({
          model: "direct",
          messages: [{ role: "user", content: "hi" }],
        });
      } finally {
        await gateway.close();
      }
    } finally {
      await upstream.close();
    }
  });
});
