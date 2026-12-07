import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import {
  isMagpieEndpoint,
  MAGPIE_LOOPBACK_KEY,
  probeMagpie,
} from "../src/gateway/magpie-discovery.js";

const servers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((close) => close()));
});

/** A stand-in for the Magpie gateway that answers /v1/models. */
async function fakeMagpie(
  handler: (
    url: string | undefined,
    authorization: string | undefined,
  ) => {
    status: number;
    body: string;
  },
): Promise<string> {
  const server = createServer((request, response) => {
    const result = handler(
      request.url,
      typeof request.headers.authorization === "string" ? request.headers.authorization : undefined,
    );
    response.writeHead(result.status, { "content-type": "application/json" });
    response.end(result.body);
  });
  await new Promise<void>((resolve) => server.listen({ host: "127.0.0.1", port: 0 }, resolve));
  servers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

describe("Magpie discovery", () => {
  it("reads the model list from a running gateway", async () => {
    let seenAuthorization: string | undefined;
    const endpoint = await fakeMagpie((url, authorization) => {
      seenAuthorization = authorization;
      expect(url).toBe("/v1/models");
      return {
        status: 200,
        body: JSON.stringify({ data: [{ id: "claude/opus" }, { id: "gpt/5" }] }),
      };
    });

    const probe = await probeMagpie(endpoint);
    expect(probe).toEqual({ endpoint, modelIds: ["claude/opus", "gpt/5"] });
    // The loopback key is the literal Magpie expects from this machine.
    expect(seenAuthorization).toBe(`Bearer ${MAGPIE_LOOPBACK_KEY}`);
  });

  it("returns null when nothing answers", async () => {
    // Port 1 on loopback refuses connections immediately.
    await expect(probeMagpie("http://127.0.0.1:1", 300)).resolves.toBeNull();
  });

  it("returns null for a non-200 answer", async () => {
    const endpoint = await fakeMagpie(() => ({ status: 503, body: "{}" }));
    await expect(probeMagpie(endpoint)).resolves.toBeNull();
  });

  it("tolerates a body that is not a model list", async () => {
    const endpoint = await fakeMagpie(() => ({ status: 200, body: "not json" }));
    await expect(probeMagpie(endpoint)).resolves.toEqual({ endpoint, modelIds: [] });
  });

  it("strips a trailing slash before probing", async () => {
    const endpoint = await fakeMagpie(() => ({
      status: 200,
      body: JSON.stringify({ data: [{ id: "m" }] }),
    }));
    const probe = await probeMagpie(`${endpoint}/`);
    expect(probe?.endpoint).toBe(endpoint);
  });

  it("recognises the default loopback endpoint", () => {
    expect(isMagpieEndpoint("http://127.0.0.1:3425/v1")).toBe(true);
    expect(isMagpieEndpoint("http://localhost:3425")).toBe(true);
    expect(isMagpieEndpoint("http://127.0.0.1:8080/v1")).toBe(false);
    expect(isMagpieEndpoint("https://api.example.com/v1")).toBe(false);
    expect(isMagpieEndpoint("not a url")).toBe(false);
  });
});
