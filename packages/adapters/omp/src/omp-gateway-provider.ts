/**
 * Writes the local Model Gateway into OMP's `models.yml`.
 *
 * OMP reads custom OpenAI-compatible providers from its agent directory
 * (`~/.omp/agent`). The endpoint is persisted here; the token is supplied at
 * runtime through the provider's `apiKey`, which OMP also accepts from an
 * environment interpolation, so no secret is written to disk.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

/** Provider id the Gateway is exposed under inside OMP. */
export const OMP_GATEWAY_PROVIDER_ID = "codexhost-gateway";

/** Environment variable OMP resolves as this provider's API key. */
const GATEWAY_TOKEN_ENV = "CODEXHOST_MODEL_GATEWAY_TOKEN";

export interface OmpGatewayProviderInput {
  /** Agent directory holding `models.yml`. */
  agentDirectory: string;
  /** Gateway base endpoint, e.g. `http://127.0.0.1:41234`. */
  endpoint: string;
  /** Model ids to expose through the Gateway. */
  modelIds: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Resolves the OMP agent directory the way OMP does. */
export function ompAgentDirectory(environment: NodeJS.ProcessEnv): string {
  const configured = environment.PI_CONFIG_DIR?.trim();
  if (configured && configured.length > 0) return path.join(configured, "agent");
  return path.join(os.homedir(), ".omp", "agent");
}

/**
 * Merges the Gateway provider into `models.yml`, leaving every other provider
 * and top-level key untouched. Returns the file it wrote.
 */
export async function ensureOmpGatewayProvider(input: OmpGatewayProviderInput): Promise<string> {
  const file = path.join(input.agentDirectory, "models.yml");
  await mkdir(input.agentDirectory, { recursive: true }).catch(() => undefined);

  let existing: Record<string, unknown> = {};
  try {
    const raw = await readFile(file, "utf8");
    const parsed: unknown = parseYaml(raw);
    if (isRecord(parsed)) existing = parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      // Never replace a file we cannot read: OMP would lose the user's providers.
      throw error;
    }
  }

  const providers = isRecord(existing.providers) ? { ...existing.providers } : {};
  const previous = isRecord(providers[OMP_GATEWAY_PROVIDER_ID])
    ? providers[OMP_GATEWAY_PROVIDER_ID]
    : {};
  providers[OMP_GATEWAY_PROVIDER_ID] = {
    ...previous,
    baseUrl: `${input.endpoint.replace(/\/+$/u, "")}/v1`,
    api: "openai-completions",
    // OMP resolves `apiKey` as an environment-variable name when one matches,
    // so the token stays in the process environment instead of this file.
    apiKey: GATEWAY_TOKEN_ENV,
    models: input.modelIds.map((id) => ({ id })),
  };

  const next = { ...existing, providers };
  await writeFile(file, stringifyYaml(next), "utf8");
  return file;
}
