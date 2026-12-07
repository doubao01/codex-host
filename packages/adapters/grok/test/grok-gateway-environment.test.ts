import { describe, expect, it } from "vitest";

import { grokGatewayEnvironment } from "../src/acp-transport.js";

describe("Grok Model Gateway routing", () => {
  it("maps Gateway coordinates onto Grok's variables", () => {
    const environment = grokGatewayEnvironment({
      CODEXHOST_MODEL_GATEWAY_ENDPOINT: "http://127.0.0.1:45999/",
      CODEXHOST_MODEL_GATEWAY_TOKEN: "gateway-token",
    });
    expect(environment).toEqual({
      GROK_BASE_URL: "http://127.0.0.1:45999/v1",
      GROK_API_KEY: "gateway-token",
    });
  });

  it("keeps an explicitly configured upstream", () => {
    const environment = grokGatewayEnvironment({
      CODEXHOST_MODEL_GATEWAY_ENDPOINT: "http://127.0.0.1:45999",
      CODEXHOST_MODEL_GATEWAY_TOKEN: "gateway-token",
      GROK_BASE_URL: "https://api.x.ai/v1",
      GROK_API_KEY: "user-key",
    });
    expect(environment).toEqual({});
  });

  it("adds nothing without Gateway coordinates", () => {
    expect(grokGatewayEnvironment(undefined)).toEqual({});
    expect(grokGatewayEnvironment({ PATH: "/bin" })).toEqual({});
  });
});
