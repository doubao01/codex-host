/**
 * Writes the local Model Gateway into Kimi Code's `config.toml`.
 *
 * Kimi reads providers only from its config file and never from shell
 * environment variables on its own. `api_key_env` points at a variable name
 * instead of storing the key, so the Gateway token stays in the process
 * environment.
 *
 * TOML round-trips lose comments and key order, so this module never rewrites a
 * file it could not parse, and it only touches the one provider table it owns.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { parse as parseToml, stringify as stringifyToml } from "smol-toml";

/** Provider id the Gateway is exposed under inside Kimi Code. */
export const KIMI_GATEWAY_PROVIDER_ID = "codexhost-gateway";

/** Environment variable Kimi reads the Gateway token from. */
const GATEWAY_TOKEN_ENV = "CODEXHOST_MODEL_GATEWAY_TOKEN";

type TomlTable = Record<string, unknown>;

export interface KimiGatewayProviderInput {
  /** Directory holding `config.toml`. */
  configDirectory: string;
  /** Gateway base endpoint, e.g. `http://127.0.0.1:41234`. */
  endpoint: string;
  /** Model ids to expose through the Gateway. */
  modelIds: readonly string[];
}

function isRecord(value: unknown): value is TomlTable {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Resolves the Kimi data directory the way the CLI does. */
export function kimiConfigDirectory(environment: NodeJS.ProcessEnv): string {
  const configured = environment.KIMI_CODE_HOME?.trim();
  if (configured && configured.length > 0) return configured;
  return path.join(os.homedir(), ".kimi-code");
}

/**
 * Merges the Gateway provider into `config.toml`, leaving every other provider,
 * model alias and top-level key untouched. Returns the file it wrote.
 */
export async function ensureKimiGatewayProvider(input: KimiGatewayProviderInput): Promise<string> {
  const file = path.join(input.configDirectory, "config.toml");
  await mkdir(input.configDirectory, { recursive: true }).catch(() => undefined);

  let existing: TomlTable = {};
  try {
    const raw = await readFile(file, "utf8");
    const parsed = parseToml(raw);
    if (isRecord(parsed)) existing = parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      // Rewriting an unparseable file would drop the user's providers and
      // comments; surface the failure so the caller can log it instead.
      throw error;
    }
  }

  const providers = isRecord(existing.providers) ? { ...existing.providers } : {};
  const previous = isRecord(providers[KIMI_GATEWAY_PROVIDER_ID])
    ? providers[KIMI_GATEWAY_PROVIDER_ID]
    : {};
  providers[KIMI_GATEWAY_PROVIDER_ID] = {
    ...previous,
    type: "openai",
    display_name: "codexhost Gateway",
    base_url: `${input.endpoint.replace(/\/+$/u, "")}/v1`,
    api_key_env: GATEWAY_TOKEN_ENV,
  };

  // Kimi selects models through aliases that name a provider, so expose one
  // alias per Gateway model while keeping the user's own aliases.
  const models = isRecord(existing.models) ? { ...existing.models } : {};
  for (const modelId of input.modelIds) {
    models[`${KIMI_GATEWAY_PROVIDER_ID}/${modelId}`] = {
      provider: KIMI_GATEWAY_PROVIDER_ID,
      model: modelId,
    };
  }

  const next: TomlTable = { ...existing, providers, models };
  await writeFile(file, `${stringifyToml(next)}\n`, "utf8");
  return file;
}
