import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  ensurePiGatewayProvider,
  PI_GATEWAY_PROVIDER_ID,
  piAgentDirectory,
} from "../src/pi-gateway-provider.js";

const directories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "codexhost-pi-gateway-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("Pi Model Gateway provider", () => {
  it("creates models.json with the Gateway provider", async () => {
    const directory = await temporaryDirectory();
    const file = await ensurePiGatewayProvider({
      agentDirectory: directory,
      endpoint: "http://127.0.0.1:41234/",
      modelIds: ["model-a", "model-b"],
    });

    const written = JSON.parse(await readFile(file, "utf8")) as {
      providers: Record<string, unknown>;
    };
    expect(written.providers[PI_GATEWAY_PROVIDER_ID]).toEqual({
      name: "codexhost Gateway",
      baseUrl: "http://127.0.0.1:41234/v1",
      api: "openai-completions",
      authHeader: true,
      models: [{ id: "model-a" }, { id: "model-b" }],
    });
  });

  it("keeps existing providers and unrelated fields", async () => {
    const directory = await temporaryDirectory();
    const file = path.join(directory, "models.json");
    await writeFile(
      file,
      JSON.stringify({
        providers: { ollama: { baseUrl: "http://localhost:11434/v1", api: "openai-completions" } },
        modelOverrides: { "gpt-5": { name: "Keep me" } },
      }),
      "utf8",
    );

    await ensurePiGatewayProvider({
      agentDirectory: directory,
      endpoint: "http://127.0.0.1:5000",
      modelIds: ["m"],
    });

    const written = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    const providers = written.providers as Record<string, unknown>;
    expect(Object.keys(providers).sort()).toEqual(["codexhost-gateway", "ollama"]);
    expect(providers.ollama).toEqual({
      baseUrl: "http://localhost:11434/v1",
      api: "openai-completions",
    });
    expect(written.modelOverrides).toEqual({ "gpt-5": { name: "Keep me" } });
  });

  it("never writes the Gateway token to disk", async () => {
    const directory = await temporaryDirectory();
    const file = await ensurePiGatewayProvider({
      agentDirectory: directory,
      endpoint: "http://127.0.0.1:6000",
      modelIds: ["m"],
    });
    const text = await readFile(file, "utf8");
    expect(text).not.toContain("apiKey");
  });

  it("refuses to replace a corrupt models.json", async () => {
    const directory = await temporaryDirectory();
    const file = path.join(directory, "models.json");
    await writeFile(file, "{ not json", "utf8");
    await expect(
      ensurePiGatewayProvider({
        agentDirectory: directory,
        endpoint: "http://127.0.0.1:7000",
        modelIds: ["m"],
      }),
    ).rejects.toThrow();
    // The user's file is left untouched so Pi keeps its providers.
    expect(await readFile(file, "utf8")).toBe("{ not json");
  });

  it("honours PI_CODING_AGENT_DIR", () => {
    expect(piAgentDirectory({ PI_CODING_AGENT_DIR: "/custom/agent" })).toBe("/custom/agent");
    expect(piAgentDirectory({})).toMatch(/\.pi[\\/]agent$/u);
  });
});
