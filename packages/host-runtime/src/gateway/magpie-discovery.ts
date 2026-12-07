/**
 * Discovers a locally running Magpie gateway.
 *
 * Magpie exposes one loopback gateway that speaks OpenAI Chat, OpenAI
 * Responses, Anthropic Messages and Gemini, and translates between them. When
 * it is running, a single provider entry gives every Harness the union of all
 * configured plans and accounts, so codexhost only has to point at it.
 *
 * The key is the literal `magpie` by design: the gateway trusts this machine
 * and does not require a secret for loopback callers.
 */
import { request as httpRequest } from "node:http";

/** Default loopback endpoint Magpie listens on. */
export const MAGPIE_DEFAULT_ENDPOINT = "http://127.0.0.1:3425";
/** Literal key Magpie accepts from this machine. */
export const MAGPIE_LOOPBACK_KEY = "magpie";

const PROBE_TIMEOUT_MS = 1_200;

export interface MagpieProbeResult {
  /** Base endpoint without a trailing slash, e.g. `http://127.0.0.1:3425`. */
  readonly endpoint: string;
  /** Model ids the gateway currently lists. */
  readonly modelIds: readonly string[];
}

function parseModelIds(body: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null) return [];
    const data = (parsed as { data?: unknown }).data;
    if (!Array.isArray(data)) return [];
    const ids: string[] = [];
    for (const entry of data) {
      if (typeof entry !== "object" || entry === null) continue;
      const id = (entry as { id?: unknown }).id;
      if (typeof id === "string" && id.trim().length > 0) ids.push(id.trim());
    }
    return ids;
  } catch {
    return [];
  }
}

/**
 * Probes one endpoint for a Magpie gateway. Resolves null when nothing answers
 * or the answer is not a model list, so callers can treat Magpie as optional.
 */
export function probeMagpie(
  endpoint: string = MAGPIE_DEFAULT_ENDPOINT,
  timeoutMs: number = PROBE_TIMEOUT_MS,
): Promise<MagpieProbeResult | null> {
  const base = endpoint.replace(/\/+$/u, "");
  let url: URL;
  try {
    url = new URL(`${base}/v1/models`);
  } catch {
    return Promise.resolve(null);
  }
  if (url.protocol !== "http:") return Promise.resolve(null);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: MagpieProbeResult | null): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const request = httpRequest(
      url,
      {
        method: "GET",
        headers: { authorization: `Bearer ${MAGPIE_LOOPBACK_KEY}`, "user-agent": "codexhost" },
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
        response.once("end", () => {
          finish({
            endpoint: base,
            modelIds: parseModelIds(Buffer.concat(chunks).toString("utf8")),
          });
        });
        response.once("error", () => finish(null));
      },
    );
    request.once("timeout", () => {
      request.destroy();
      finish(null);
    });
    request.once("error", () => finish(null));
    request.end();
  });
}

/** True when the candidate looks like a Magpie loopback gateway. */
export function isMagpieEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    const host = url.hostname;
    const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
    return loopback && url.port === "3425";
  } catch {
    return false;
  }
}
