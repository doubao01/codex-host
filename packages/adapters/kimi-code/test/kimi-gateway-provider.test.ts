import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { parse as parseToml } from "smol-toml";

import {
  ensureKimiGatewayProvider,
  KIMI_GATEWAY_PROVIDER_ID,
  kimiConfigDirectory,
} from "../src/kimi-gateway-provider.js";

const directories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "codexhost-kimi-gateway-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

type TomlShape = {
  providers?: Record<string, Record<string, unknown>>;
  models?: Record<string, Record<string, unknown>>;
  default_model?: unknown;
};

describe("Kimi Model Gateway provider", () => {
  it("creates config.toml with the Gateway provider and model aliases", async () => {
    const directory = await temporaryDirectory();
    const file = await ensureKimiGatewayProvider({
      configDirectory: directory,
      endpoint: "http://127.0.0.1:41234/",
      modelIds: ["model-a", "model-b"],
    });
    const written = parseToml(await readFile(file, "utf8")) as TomlShape;
    expect(written.providers?.[KIMI_GATEWAY_PROVIDER_ID]).toEqual({
      type: "openai",
      display_name: "codexhost Gateway",
      base_url: "http://127.0.0.1:41234/v1",
      // The token is referenced by variable name, never stored.
      api_key_env: "CODEXHOST_MODEL_GATEWAY_TOKEN",
    });
    expect(written.models?.[`${KIMI_GATEWAY_PROVIDER_ID}/model-a`]).toEqual({
      provider: KIMI_GATEWAY_PROVIDER_ID,
      model: "model-a",
    });
    expect(written.models?.[`${KIMI_GATEWAY_PROVIDER_ID}/model-b`]).toEqual({
      provider: KIMI_GATEWAY_PROVIDER_ID,
      model: "model-b",
    });
  });

  it("keeps existing providers, aliases and top-level keys", async () => {
    const directory = await temporaryDirectory();
    const file = path.join(directory, "config.toml");
    await writeFile(
      file,
      [
        'default_model = "kimi-code/k3"',
        "",
        '[providers."managed:kimi-code"]',
        'type = "kimi"',
        'base_url = "https://api.kimi.com/coding/v1"',
        "",
        '[models."kimi-code/k3"]',
        'provider = "managed:kimi-code"',
        'model = "k3"',
      ].join("\n"),
      "utf8",
    );

    await ensureKimiGatewayProvider({
      configDirectory: directory,
      endpoint: "http://127.0.0.1:5000",
      modelIds: ["m"],
    });

    const written = parseToml(await readFile(file, "utf8")) as TomlShape;
    expect(written.default_model).toBe("kimi-code/k3");
    expect(Object.keys(written.providers ?? {}).sort()).toEqual([
      "codexhost-gateway",
      "managed:kimi-code",
    ]);
    expect(written.providers?.["managed:kimi-code"]).toEqual({
      type: "kimi",
      base_url: "https://api.kimi.com/coding/v1",
    });
    expect(written.models?.["kimi-code/k3"]).toEqual({
      provider: "managed:kimi-code",
      model: "k3",
    });
  });

  it("never writes a literal token", async () => {
    const directory = await temporaryDirectory();
    const file = await ensureKimiGatewayProvider({
      configDirectory: directory,
      endpoint: "http://127.0.0.1:6000",
      modelIds: ["m"],
    });
    const text = await readFile(file, "utf8");
    expect(text).not.toMatch(/[0-9a-f]{64}/u);
    expect(text).toContain("api_key_env");
  });

  it("refuses to rewrite an unparseable config.toml", async () => {
    const directory = await temporaryDirectory();
    const file = path.join(directory, "config.toml");
    const broken = "[providers.broken\nkey =";
    await writeFile(file, broken, "utf8");
    await expect(
      ensureKimiGatewayProvider({
        configDirectory: directory,
        endpoint: "http://127.0.0.1:7000",
        modelIds: ["m"],
      }),
    ).rejects.toThrow();
    // The user's file survives so the CLI keeps working.
    expect(await readFile(file, "utf8")).toBe(broken);
  });

  it("honours KIMI_CODE_HOME", () => {
    expect(kimiConfigDirectory({ KIMI_CODE_HOME: "/custom/kimi" })).toBe("/custom/kimi");
    expect(kimiConfigDirectory({})).toMatch(/\.kimi-code$/u);
  });
});
