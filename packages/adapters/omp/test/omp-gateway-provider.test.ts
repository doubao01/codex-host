import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import {
  ensureOmpGatewayProvider,
  OMP_GATEWAY_PROVIDER_ID,
  ompAgentDirectory,
} from "../src/omp-gateway-provider.js";

const directories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "codexhost-omp-gateway-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("OMP Model Gateway provider", () => {
  it("creates models.yml with the Gateway provider", async () => {
    const directory = await temporaryDirectory();
    const file = await ensureOmpGatewayProvider({
      agentDirectory: directory,
      endpoint: "http://127.0.0.1:41234/",
      modelIds: ["model-a"],
    });
    const written = parseYaml(await readFile(file, "utf8")) as {
      providers: Record<string, Record<string, unknown>>;
    };
    expect(written.providers[OMP_GATEWAY_PROVIDER_ID]).toEqual({
      baseUrl: "http://127.0.0.1:41234/v1",
      api: "openai-completions",
      // OMP resolves an env-var name here, so no token reaches the file.
      apiKey: "CODEXHOST_MODEL_GATEWAY_TOKEN",
      models: [{ id: "model-a" }],
    });
  });

  it("keeps existing providers and top-level keys", async () => {
    const directory = await temporaryDirectory();
    const file = path.join(directory, "models.yml");
    await writeFile(
      file,
      [
        "modelRoles:",
        "  default: spark/minimax-m3",
        "providers:",
        "  spark:",
        "    baseUrl: http://10.0.0.1:8000/v1",
        "    api: openai-completions",
      ].join("\n"),
      "utf8",
    );

    await ensureOmpGatewayProvider({
      agentDirectory: directory,
      endpoint: "http://127.0.0.1:5000",
      modelIds: ["m"],
    });

    const written = parseYaml(await readFile(file, "utf8")) as {
      modelRoles: unknown;
      providers: Record<string, unknown>;
    };
    expect(written.modelRoles).toEqual({ default: "spark/minimax-m3" });
    expect(Object.keys(written.providers).sort()).toEqual(["codexhost-gateway", "spark"]);
    expect(written.providers.spark).toEqual({
      baseUrl: "http://10.0.0.1:8000/v1",
      api: "openai-completions",
    });
  });

  it("never writes a literal token", async () => {
    const directory = await temporaryDirectory();
    const file = await ensureOmpGatewayProvider({
      agentDirectory: directory,
      endpoint: "http://127.0.0.1:6000",
      modelIds: ["m"],
    });
    const text = await readFile(file, "utf8");
    // Only the variable name appears, never a 64-hex secret.
    expect(text).not.toMatch(/[0-9a-f]{64}/u);
  });

  it("refuses to replace an unreadable models.yml", async () => {
    const directory = await temporaryDirectory();
    const file = path.join(directory, "models.yml");
    const broken = "providers: [unclosed";
    await writeFile(file, broken, "utf8");
    await expect(
      ensureOmpGatewayProvider({
        agentDirectory: directory,
        endpoint: "http://127.0.0.1:7000",
        modelIds: ["m"],
      }),
    ).rejects.toThrow();
    expect(await readFile(file, "utf8")).toBe(broken);
  });

  it("honours PI_CONFIG_DIR", () => {
    expect(ompAgentDirectory({ PI_CONFIG_DIR: "/custom" })).toBe(path.join("/custom", "agent"));
    expect(ompAgentDirectory({})).toMatch(/\.omp[\\/]agent$/u);
  });
});
