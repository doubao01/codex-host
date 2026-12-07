/**
 * Asks a running Magpie gateway for a Harness's configuration files.
 *
 * Magpie owns the per-agent wiring knowledge: which file an agent reads, what
 * shape it expects, and how the key is referenced without being written down.
 * Rather than duplicating that in this repository, call its
 * `POST /v1/magpie/agent-config` route and apply the files it returns.
 *
 * Only the agents Magpie can generate for are supported here
 * (`codex`, `claude-code`, `opencode`, `dsh`); anything else answers 422 and
 * the caller keeps its own wiring.
 */
import { request as httpRequest } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

/** Agents Magpie can generate configuration for. */
export const MAGPIE_CONFIGURABLE_AGENTS = ["codex", "claude-code", "opencode", "dsh"] as const;

export type MagpieConfigurableAgent = (typeof MAGPIE_CONFIGURABLE_AGENTS)[number];

const REQUEST_TIMEOUT_MS = 5_000;

/** One file Magpie wants written, with its path relative to the agent's home. */
export interface MagpieGeneratedFile {
  readonly path: string;
  readonly content: string;
  readonly mode?: string;
}

export interface MagpieAgentConfigInput {
  /** Magpie endpoint, e.g. `http://127.0.0.1:3425`. */
  endpoint: string;
  /** Gateway key; defaults to the loopback literal. */
  key?: string;
  /** Which agent's files to generate. */
  agent: MagpieConfigurableAgent;
  /** Name of the environment variable holding the key on the target machine. */
  keyEnv?: string;
  /** Model the agent should start on. */
  model?: string;
  /** Models the agent's list should hold. */
  models?: readonly string[];
}

export interface MagpieAgentConfigResult {
  readonly agent: string;
  readonly model?: string;
  readonly files: readonly MagpieGeneratedFile[];
}

export function isMagpieConfigurableAgent(value: string): value is MagpieConfigurableAgent {
  return (MAGPIE_CONFIGURABLE_AGENTS as readonly string[]).includes(value);
}

function parseResult(body: string): MagpieAgentConfigResult | null {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.agent !== "string" || !Array.isArray(record.files)) return null;
    const files: MagpieGeneratedFile[] = [];
    for (const entry of record.files) {
      if (typeof entry !== "object" || entry === null) continue;
      const file = entry as Record<string, unknown>;
      if (typeof file.path !== "string" || typeof file.content !== "string") continue;
      files.push({
        path: file.path,
        content: file.content,
        ...(typeof file.mode === "string" ? { mode: file.mode } : {}),
      });
    }
    return {
      agent: record.agent,
      ...(typeof record.model === "string" ? { model: record.model } : {}),
      files,
    };
  } catch {
    return null;
  }
}

/**
 * Fetches generated configuration. Resolves null when the gateway is
 * unreachable, rejects the agent, or answers with anything unexpected, so the
 * caller can fall back to its own wiring.
 */
export function fetchMagpieAgentConfig(
  input: MagpieAgentConfigInput,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<MagpieAgentConfigResult | null> {
  const base = input.endpoint.replace(/\/+$/u, "");
  let url: URL;
  try {
    url = new URL(`${base}/v1/magpie/agent-config`);
  } catch {
    return Promise.resolve(null);
  }
  if (url.protocol !== "http:") return Promise.resolve(null);

  const payload = JSON.stringify({
    agent: input.agent,
    gateway: base,
    ...(input.keyEnv ? { key_env: input.keyEnv } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.models && input.models.length > 0 ? { models: [...input.models] } : {}),
  });
  const key = input.key ?? "magpie";

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: MagpieAgentConfigResult | null): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const request = httpRequest(
      url,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(payload)),
          "user-agent": "codexhost",
        },
        timeout: timeoutMs,
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          finish(null);
          return;
        }
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.once("end", () => finish(parseResult(Buffer.concat(chunks).toString("utf8"))));
        response.once("error", () => finish(null));
      },
    );
    request.once("timeout", () => {
      request.destroy();
      finish(null);
    });
    request.once("error", () => finish(null));
    request.end(payload);
  });
}

/**
 * Writes the generated files under `homeDirectory`. Paths are resolved and
 * confined to that directory so a malformed answer cannot escape it.
 */
export async function applyMagpieAgentConfig(
  result: MagpieAgentConfigResult,
  homeDirectory: string,
): Promise<readonly string[]> {
  const root = path.resolve(homeDirectory);
  const written: string[] = [];
  for (const file of result.files) {
    const target = path.resolve(root, file.path);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) continue;
    await mkdir(path.dirname(target), { recursive: true }).catch(() => undefined);
    await writeFile(target, file.content, "utf8");
    written.push(target);
  }
  return written;
}
