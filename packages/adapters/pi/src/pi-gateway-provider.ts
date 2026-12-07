/**
 * Writes the local Model Gateway into Pi's `models.json`.
 *
 * Pi reads custom OpenAI-compatible providers from the agent directory
 * (`$PI_CODING_AGENT_DIR`, default `~/.pi/agent`). The Gateway endpoint is
 * persisted here; the token is not, so the caller passes it at spawn time
 * through Pi's `--api-key`, which Pi consults before any stored credential.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** Provider id the Gateway is exposed under inside Pi. */
export const PI_GATEWAY_PROVIDER_ID = "codexhost-gateway";

export interface PiGatewayProviderInput {
  /** Agent directory holding `models.json`. */
  agentDirectory: string;
  /** Gateway base endpoint, e.g. `http://127.0.0.1:41234`. */
  endpoint: string;
  /** Model ids to expose through the Gateway. */
  modelIds: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Resolves the agent directory the same way Pi does. */
export function piAgentDirectory(environment: NodeJS.ProcessEnv): string {
  const configured = environment.PI_CODING_AGENT_DIR?.trim();
  if (configured && configured.length > 0) return configured;
  return path.join(os.homedir(), ".pi", "agent");
}

/**
 * Merges the Gateway provider into `models.json`, leaving every other provider,
 * model override and top-level field untouched. Returns the file it wrote.
 */
export async function ensurePiGatewayProvider(input: PiGatewayProviderInput): Promise<string> {
  const file = path.join(input.agentDirectory, "models.json");
  await mkdir(input.agentDirectory, { recursive: true }).catch(() => undefined);

  let existing: Record<string, unknown> = {};
  try {
    const raw = await readFile(file, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed)) existing = parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      // A corrupt file must not be silently replaced: Pi would lose the user's
      // providers. Surface it so the Session fails with a clear reason.
      throw error;
    }
  }

  const providers = isRecord(existing.providers) ? { ...existing.providers } : {};
  const previous = isRecord(providers[PI_GATEWAY_PROVIDER_ID])
    ? providers[PI_GATEWAY_PROVIDER_ID]
    : {};
  providers[PI_GATEWAY_PROVIDER_ID] = {
    ...previous,
    name: "codexhost Gateway",
    baseUrl: `${input.endpoint.replace(/\/+$/u, "")}/v1`,
    api: "openai-completions",
    authHeader: true,
    models: input.modelIds.map((id) => ({ id })),
  };

  const next = { ...existing, providers };
  await writeFile(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return file;
}
